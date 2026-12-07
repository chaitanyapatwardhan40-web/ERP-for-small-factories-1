"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { audit } from "@/lib/audit";
import { formObject, optStr, reqStr, withFormErrors } from "@/lib/forms";
import { today } from "@/lib/money";
import type { ActionState } from "@/components/ui/form";
import { accounts } from "@/lib/db/schema";
import { asc, eq } from "drizzle-orm";
import { ENTITIES, JOIN, detectSource, guessEntity, heuristicMapping, type EntityKind, type Mapping } from "./mapping";
import { parseSpreadsheet, type Sheet } from "./parse";
import { adviseMapping } from "./ai";
import { runImport, type ImportResult } from "./service";
import { previewImport, type Preview } from "./validate";

export type PreviewState = NonNullable<ActionState> & {
  preview?: {
    filename: string;
    sheets: { name: string; rowCount: number }[];
    sheetIndex: number;
    headers: string[];
    sample: Record<string, string>[];
    rowCount: number;
    kind: EntityKind;
    mapping: Mapping;
    notes: string[];
    /** "QuickBooks Online customer list" when the file is one we recognise. */
    source?: { system: string; label: string };
    aiModel?: string;
    check: Preview;
    /** The chart of accounts, for the trial balance review. */
    chart?: { id: string; label: string }[];
    asOf: string;
    payload: string; // base64 JSON of the sheet rows, carried through the confirm form
  };
  result?: ImportResult & { kind: EntityKind };
};

const nonNull = (m: Mapping) => Object.fromEntries(Object.entries(m).filter(([, v]) => v));

/** Read the mapping the form sends back: one select per field, with joined columns allowed. */
function mappingFromForm(formData: FormData, kind: EntityKind, headers: string[]): Mapping {
  const mapping: Mapping = {};
  for (const f of ENTITIES[kind].fields) {
    const v = String(formData.get(`map[${f.key}]`) ?? "");
    const ok = v && (headers.includes(v) || (v.includes(JOIN) && v.split(JOIN).every((h) => headers.includes(h))));
    mapping[f.key] = ok ? v : null;
  }
  return mapping;
}

export async function previewImportAction(_prev: PreviewState, formData: FormData): Promise<PreviewState> {
  const out = await withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const file = formData.get("file");
    const sheetIndex = Number(formData.get("sheetIndex") ?? 0) || 0;
    const forcedKind = String(formData.get("kind") ?? "") as EntityKind | "";
    const asOf = String(formData.get("asOf") ?? "") || today();
    let sheets: Sheet[];
    let filename: string;
    if (file instanceof File && file.size > 0) {
      filename = file.name;
      sheets = parseSpreadsheet(file.name, Buffer.from(await file.arrayBuffer()));
    } else {
      // Re-run on an already parsed payload (user changed the sheet, the kind or a column).
      const payload = String(formData.get("payload") ?? "");
      filename = String(formData.get("filename") ?? "sheet");
      if (!payload) return { error: "Choose a file first." };
      sheets = JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as Sheet[];
    }
    const sheet = sheets[Math.min(sheetIndex, sheets.length - 1)];
    if (!sheet || !sheet.headers.length) return { error: "Could not find a header row in that sheet." };
    const known = detectSource(sheet.headers, sheet.preamble);
    const guess = (forcedKind && forcedKind in ENTITIES ? forcedKind : guessEntity(sheet.headers, sheet.rows, sheet.preamble)) as EntityKind;
    let kind = guess;
    let mapping = heuristicMapping(kind, sheet.headers);
    let notes: string[] = [];
    let aiModel: string | undefined;
    let source: { system: string; label: string } | undefined;
    if (known && known.kind === kind) {
      mapping = { ...mapping, ...nonNull(known.mapping) };
      source = { system: known.system, label: known.label };
      if (known.note) notes.push(known.note);
    } else if (!forcedKind) {
      const ai = await adviseMapping(sheet.headers, sheet.rows.slice(0, 5), guess);
      if (ai) {
        kind = ai.kind;
        mapping = { ...heuristicMapping(ai.kind, sheet.headers), ...nonNull(ai.mapping) };
        notes = ai.notes;
        aiModel = ai.model;
      }
    }
    // The user's own column choices, when they re-ran after changing one (and did not change the kind).
    const prevKind = String(formData.get("prevKind") ?? "");
    if (String(formData.get("remap") ?? "") === "1" && prevKind === kind) mapping = mappingFromForm(formData, kind, sheet.headers);
    const def = ENTITIES[kind];
    const missing = def.fields.filter((f) => f.required && !mapping[f.key]).map((f) => f.label);
    if (missing.length) notes = [`Still needs a column for: ${missing.join(", ")}.`, ...notes];
    const db = await getDb();
    const check = await previewImport(db, ctx.orgId, kind, mapping, sheet.rows);
    const chart = kind === "trial_balance" ? (await db.select({ id: accounts.id, code: accounts.code, name: accounts.name }).from(accounts).where(eq(accounts.orgId, ctx.orgId)).orderBy(asc(accounts.code))).map((a) => ({ id: a.id, label: `${a.code} ${a.name}` })) : undefined;
    return {
      preview: {
        filename,
        sheets: sheets.map((s) => ({ name: s.name, rowCount: s.rows.length })),
        sheetIndex: Math.min(sheetIndex, sheets.length - 1),
        headers: sheet.headers,
        sample: sheet.rows.slice(0, 5),
        rowCount: sheet.rows.length,
        kind,
        mapping,
        notes,
        source,
        aiModel,
        check,
        chart,
        asOf,
        payload: Buffer.from(JSON.stringify(sheets)).toString("base64"),
      },
    } satisfies PreviewState;
  });
  return out as PreviewState;
}

export async function confirmImportAction(_prev: PreviewState, formData: FormData): Promise<PreviewState> {
  const out = await withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const head = z.object({ kind: reqStr, payload: reqStr, sheetIndex: optStr, asOf: optStr, system: optStr }).parse(formObject(formData));
    const kind = head.kind as EntityKind;
    if (!(kind in ENTITIES)) return { error: "Unknown sheet kind" };
    const sheets = JSON.parse(Buffer.from(head.payload, "base64").toString("utf8")) as Sheet[];
    const sheet = sheets[Number(head.sheetIndex ?? 0) || 0];
    const mapping = mappingFromForm(formData, kind, sheet.headers);
    const targets: Record<number, string> = {};
    for (const [k, v] of formData.entries()) {
      const m = k.match(/^tb\[(\d+)\]$/);
      if (m && typeof v === "string") targets[Number(m[1])] = v;
    }
    const db = await getDb();
    const result = await db.transaction((tx) => runImport(tx, ctx, kind, mapping, sheet.rows, { asOf: head.asOf || undefined, targets, system: head.system || undefined }));
    await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "import.run", entityType: "import", data: { kind, system: head.system, ...result, errors: result.errors.slice(0, 10) } });
    for (const p of ["/items", "/customers", "/vendors", "/inventory", "/invoices", "/bills", "/books", "/"]) revalidatePath(p);
    return { result: { ...result, kind } } satisfies PreviewState;
  });
  return out as PreviewState;
}
