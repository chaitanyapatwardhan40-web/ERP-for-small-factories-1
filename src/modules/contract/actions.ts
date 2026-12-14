"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { bomRevisions, customerParts, customers, items, orgs } from "@/lib/db/schema";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { audit } from "@/lib/audit";
import { formLines, formObject, optStr, reqStr, withFormErrors } from "@/lib/forms";
import { fmtQty } from "@/lib/money";
import { qtyWords } from "@/lib/units";
import type { ActionState } from "@/components/ui/form";
import { parseSpreadsheet, type Sheet } from "@/modules/importer/parse";
import { storeUpload, attachStored } from "@/modules/documents/attach";
import { receiveFromCustomer, returnToCustomer } from "./supplied";
import { pickKit } from "./kits";
import { BOM_FIELDS, bomColumns, currentBomLines, diffBom, isBomHeader, matchBomRows, nextRev, readBomRows, saveBomRevision, type BomColumns, type BomDecision, type BomDiffLine, type BomMatch } from "./bom-import";
import { sampleBomSheet } from "./sample-bom";

// --- Parts a customer supplies -------------------------------------------------------------

export async function receiveFromCustomerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const input = z.object({ itemId: reqStr, qty: z.coerce.number().positive(), locationId: reqStr, lotNumber: optStr, reference: optStr }).parse(formObject(formData));
    const db = await getDb();
    const r = await db.transaction((tx) => receiveFromCustomer(tx, ctx, input));
    for (const p of [`/items/${input.itemId}`, "/inventory", "/work-orders/clear", "/purchasing/shortages"]) revalidatePath(p);
    return { ok: `${qtyWords(r.qty, r.uom)} of ${r.sku} in from ${r.customer}. It is theirs: nothing was posted to the books.` };
  }, formData);
}

export async function returnToCustomerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const input = z.object({ itemId: reqStr, qty: z.coerce.number().positive(), locationId: reqStr, lotNumber: optStr, reference: optStr }).parse(formObject(formData));
    const db = await getDb();
    const r = await db.transaction((tx) => returnToCustomer(tx, ctx, input));
    for (const p of [`/items/${input.itemId}`, "/inventory", "/work-orders/clear"]) revalidatePath(p);
    return { ok: `${qtyWords(r.qty, r.uom)} of ${r.sku} returned to ${r.customer}.` };
  }, formData);
}

/** What a customer calls a part: their number for it. */
export async function saveCustomerPartAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const input = z.object({ itemId: reqStr, customerId: reqStr, partNumber: reqStr, description: optStr }).parse(formObject(formData));
    const db = await getDb();
    const [[it], [cust]] = await Promise.all([
      db.select({ id: items.id }).from(items).where(and(eq(items.id, input.itemId), eq(items.orgId, ctx.orgId))),
      db.select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.id, input.customerId), eq(customers.orgId, ctx.orgId))),
    ]);
    if (!it || !cust) return { error: "Part or customer not found." };
    const [taken] = await db.select({ itemId: customerParts.itemId, sku: items.sku }).from(customerParts).innerJoin(items, eq(items.id, customerParts.itemId)).where(and(eq(customerParts.orgId, ctx.orgId), eq(customerParts.customerId, cust.id), eq(customerParts.partNumber, input.partNumber)));
    if (taken && taken.itemId !== it.id) return { error: `${cust.name} already uses ${input.partNumber} for ${taken.sku}.` };
    if (!taken) await db.insert(customerParts).values({ orgId: ctx.orgId, customerId: cust.id, itemId: it.id, partNumber: input.partNumber, description: input.description ?? null });
    await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "item.customer_part", entityType: "item", entityId: it.id, data: { customerId: cust.id, partNumber: input.partNumber } });
    revalidatePath(`/items/${it.id}`);
    return { ok: `${cust.name} calls it ${input.partNumber}.` };
  }, formData);
}

export async function removeCustomerPartAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "master.edit");
  const { id, itemId } = z.object({ id: reqStr, itemId: reqStr }).parse(formObject(formData));
  const db = await getDb();
  await db.delete(customerParts).where(and(eq(customerParts.id, id), eq(customerParts.orgId, ctx.orgId)));
  revalidatePath(`/items/${itemId}`);
}

// --- Kits ----------------------------------------------------------------------------------

export async function pickKitAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const { workOrderId } = z.object({ workOrderId: reqStr }).parse(formObject(formData));
    const picks = z.array(z.object({ itemId: reqStr, locationId: reqStr, lotNumber: optStr, qty: z.coerce.number().min(0).optional() })).parse(formLines(formData));
    const db = await getDb();
    const r = await db.transaction((tx) => pickKit(tx, ctx, workOrderId, picks.map((p) => ({ itemId: p.itemId, locationId: p.locationId, lotNumber: p.lotNumber ?? null, qty: p.qty ?? 0 }))));
    for (const p of [`/work-orders/${workOrderId}`, `/work-orders/${workOrderId}/kit`, "/work-orders/clear", "/work-orders"]) revalidatePath(p);
    if (r.state === "picked") return { ok: `Kit picked for ${r.number}: everything is issued to the job.` };
    return { ok: `${r.picked} ${r.picked === 1 ? "pick" : "picks"} issued to ${r.number}. Still to pull: ${r.open.map((o) => `${o.sku} (${fmtQty(o.need)} ${o.uom}${o.coming ? `, ${o.coming}` : ""})`).join("; ")}.` };
  }, formData);
}

// --- A customer's bill of materials, from their sheet -----------------------------------------

export type BomPreviewState = NonNullable<ActionState> & {
  preview?: {
    itemId: string;
    filename: string;
    sample: boolean;
    sheets: { name: string; rowCount: number }[];
    sheetIndex: number;
    headers: string[];
    columns: BomColumns;
    customerId: string | null;
    customer: string | null;
    rev: string;
    currentRev: string | null;
    rows: BomMatch[];
    diff: BomDiffLine[];
    problems: string[];
    payload: string;
    /** The customer's own file, carried to the save so it can be kept with the part. Small files only. */
    original: { name: string; mime: string; b64: string } | null;
  };
  saved?: { itemId: string; rev: string; lines: number; created: number; replaced: string | null };
};

/** The customer's file is kept with the part when it is no bigger than this. */
const KEEP_BYTES = 1_500_000;

const columnsFromForm = (formData: FormData, headers: string[], fallback: BomColumns): BomColumns => {
  const out = { ...fallback };
  for (const f of BOM_FIELDS) {
    const raw = formData.get(`col[${f.key}]`);
    if (raw === null) continue;
    const v = String(raw);
    out[f.key] = v && headers.includes(v) ? v : null;
  }
  return out;
};

/** Read the sheet (or the one carried from the last look), match its lines, and set it against the revision in force. */
export async function previewBomAction(_prev: BomPreviewState, formData: FormData): Promise<BomPreviewState> {
  const out = await withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const head = z.object({ itemId: reqStr, customerId: optStr, rev: optStr, sheetIndex: optStr, payload: optStr, filename: optStr, sample: optStr, originalName: optStr, originalMime: optStr, originalB64: optStr }).parse(formObject(formData));
    const db = await getDb();
    const [item] = await db.select().from(items).where(and(eq(items.id, head.itemId), eq(items.orgId, ctx.orgId)));
    if (!item) return { error: "Part not found." };
    const cust = head.customerId ? (await db.select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.id, head.customerId), eq(customers.orgId, ctx.orgId))))[0] : null;
    const file = formData.get("file");
    let sheets: Sheet[];
    let filename: string;
    let sample = false;
    let original: { name: string; mime: string; b64: string } | null = head.originalName && head.originalB64 ? { name: head.originalName, mime: head.originalMime ?? "application/octet-stream", b64: head.originalB64 } : null;
    if (head.sample === "1" && !head.payload) {
      const s = await sampleBomSheet(db, ctx.orgId, item.id, cust?.id ?? null);
      sheets = [s.sheet];
      filename = s.filename;
      sample = true;
    } else if (file instanceof File && file.size > 0) {
      filename = file.name;
      const bytes = Buffer.from(await file.arrayBuffer());
      sheets = parseSpreadsheet(file.name, bytes, isBomHeader);
      original = bytes.length <= KEEP_BYTES ? { name: file.name, mime: file.type || "application/octet-stream", b64: bytes.toString("base64") } : null;
    } else if (head.payload) {
      filename = head.filename ?? "sheet";
      sheets = JSON.parse(Buffer.from(head.payload, "base64").toString("utf8")) as Sheet[];
      sample = head.sample === "1";
    } else return { error: "Choose the customer's file first." };
    const sheetIndex = Math.min(Number(head.sheetIndex ?? 0) || 0, sheets.length - 1);
    const sheet = sheets[sheetIndex];
    if (!sheet || !sheet.headers.length) return { error: "Could not find a header row in that sheet." };
    const columns = columnsFromForm(formData, sheet.headers, bomColumns(sheet.headers));
    const read = readBomRows(sheet, columns, cust?.name ?? null);
    const [rows, current, revs] = await Promise.all([
      matchBomRows(db, ctx.orgId, cust?.id ?? null, read.rows),
      currentBomLines(db, ctx.orgId, item.id),
      db.select({ rev: bomRevisions.rev }).from(bomRevisions).where(and(eq(bomRevisions.orgId, ctx.orgId), eq(bomRevisions.itemId, item.id))),
    ]);
    const taken = revs.map((r) => r.rev);
    const fromSheet = read.rev && !taken.some((t) => t.toLowerCase() === read.rev!.toLowerCase()) ? read.rev : null;
    const rev = head.rev?.trim() || fromSheet || nextRev(taken);
    const problems = [...read.problems];
    if (read.rev && !fromSheet && !head.rev) problems.push(`The sheet says revision ${read.rev}, which ${item.sku} already has. It will be saved as ${rev} unless you type another.`);
    if (!rows.length && !problems.length) problems.push("No lines with a part number were found in that sheet.");
    const diff = diffBom(
      current.lines,
      rows.map((r) => ({ itemId: r.match?.itemId ?? null, sku: r.match?.sku ?? r.partNumber, name: r.match?.name ?? r.description, qty: r.qty })),
    );
    return {
      preview: {
        itemId: item.id,
        filename,
        sample,
        sheets: sheets.map((s) => ({ name: s.name, rowCount: s.rows.length })),
        sheetIndex,
        headers: sheet.headers,
        columns,
        customerId: cust?.id ?? null,
        customer: cust?.name ?? null,
        rev,
        currentRev: current.rev,
        rows,
        diff,
        problems,
        payload: Buffer.from(JSON.stringify(sheets)).toString("base64"),
        original: sample ? null : original,
      },
    } satisfies BomPreviewState;
  });
  return out as BomPreviewState;
}

/** Save what was checked as the part's new revision. Each line not matched says what it becomes. */
export async function saveBomAction(_prev: BomPreviewState, formData: FormData): Promise<BomPreviewState> {
  const out = await withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const head = z.object({ itemId: reqStr, customerId: optStr, rev: reqStr, sheetIndex: optStr, payload: reqStr, filename: optStr, notes: optStr, sample: optStr, originalName: optStr, originalMime: optStr, originalB64: optStr }).parse(formObject(formData));
    const db = await getDb();
    const [item] = await db.select().from(items).where(and(eq(items.id, head.itemId), eq(items.orgId, ctx.orgId)));
    if (!item) return { error: "Part not found." };
    const cust = head.customerId ? (await db.select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.id, head.customerId), eq(customers.orgId, ctx.orgId))))[0] : null;
    const sheets = JSON.parse(Buffer.from(head.payload, "base64").toString("utf8")) as Sheet[];
    const sheet = sheets[Math.min(Number(head.sheetIndex ?? 0) || 0, sheets.length - 1)];
    const columns = columnsFromForm(formData, sheet.headers, bomColumns(sheet.headers));
    const read = readBomRows(sheet, columns, cust?.name ?? null);
    if (read.problems.length) return { error: read.problems[0] };
    const rows = await matchBomRows(db, ctx.orgId, cust?.id ?? null, read.rows);
    // What each unmatched line becomes; a part number typed next to it says it is that part here.
    const typedSkus = rows.map((r) => String(formData.get(`as[${r.row}]`) ?? "").trim()).filter(Boolean);
    const typed = typedSkus.length ? await db.select({ id: items.id, sku: items.sku }).from(items).where(eq(items.orgId, ctx.orgId)) : [];
    const lines: BomDecision[] = [];
    for (const r of rows) {
      const base = { partNumber: r.partNumber, description: r.description, qty: r.qty, refDes: r.refDes };
      if (r.match) {
        lines.push({ ...base, action: "use", itemId: r.match.itemId });
        continue;
      }
      const sku = String(formData.get(`as[${r.row}]`) ?? "").trim();
      if (sku) {
        const hit = typed.find((t) => t.sku.toLowerCase() === sku.toLowerCase());
        if (!hit) return { error: `${r.partNumber}: there is no part ${sku} here. Check the part number, or choose what the line becomes.` };
        lines.push({ ...base, action: "use", itemId: hit.id });
        continue;
      }
      const action = String(formData.get(`do[${r.row}]`) ?? "");
      if (action !== "supplied" && action !== "buy" && action !== "skip") return { error: `${r.partNumber} is not a part here yet. Choose what it becomes.` };
      lines.push({ ...base, action });
    }
    const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
    const saved = await db.transaction((tx) => saveBomRevision(tx, ctx, { itemId: item.id, customerId: cust?.id ?? null, rev: head.rev, filename: head.filename ?? null, notes: head.notes ?? null, overheadPct: org?.settings.overheadPct ?? 0, lines }));
    // The customer's own file is kept with the part, unless it was the sample drawn here.
    if (head.sample !== "1" && head.originalName && head.originalB64) {
      const stored = await storeUpload(ctx.orgId, new File([Buffer.from(head.originalB64, "base64")], head.originalName, { type: head.originalMime ?? "application/octet-stream" }));
      await attachStored(db, ctx, "item", item.id, stored, { kind: "document", revision: saved.rev, note: `Bill of materials rev ${saved.rev}${cust ? ` from ${cust.name}` : ""}` });
    }
    for (const p of [`/items/${item.id}`, "/items", "/work-orders/clear"]) revalidatePath(p);
    return { saved: { itemId: item.id, rev: saved.rev, lines: saved.lines, created: saved.created, replaced: saved.replaced } } satisfies BomPreviewState;
  });
  return out as BomPreviewState;
}
