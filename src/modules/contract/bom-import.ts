import { and, asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { bomLines, bomRevisions, customerParts, customers, items, locations, vendorItems } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { round4 } from "@/lib/money";
import { toNumber, type Sheet } from "@/modules/importer/parse";
import { activeBom, refreshStandardCost } from "@/modules/items/service";
import { BOM_FIELDS, type BomColumns } from "./bom-fields";

/**
 * A customer's bill of materials, read from their spreadsheet into a new
 * revision. Their sheet is in their part numbers: each line is matched to a
 * part here (by the number they use for it, by the part number here, or by a
 * vendor's part number), and what is not found becomes a new part, theirs or
 * bought. The revision in force is compared line by line before anything is
 * saved. Jobs already open keep the revision they were released with.
 */
export class BomImportError extends Error {}
type Actor = { orgId: string; userId: string };

export { BOM_FIELDS, type BomColumns };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9#/]+/g, " ").trim();

/** Which column is which, from the headers: the exact name first, then one that contains it. */
export function bomColumns(headers: string[]): BomColumns {
  const out: BomColumns = { partNumber: null, description: null, qty: null, refDes: null, supplied: null, rev: null };
  const taken = new Set<string>();
  for (const pass of ["exact", "contains"] as const) {
    for (const f of BOM_FIELDS) {
      if (out[f.key]) continue;
      // The likeliest name first: a sheet with both "Item" and "Part Number" means the second.
      const hit = f.aliases.map((a) => headers.find((h) => !taken.has(h) && (pass === "exact" ? norm(h) === a : a.length > 3 && norm(h).includes(a)))).find((h) => h);
      if (hit) {
        out[f.key] = hit;
        taken.add(hit);
      }
    }
  }
  return out;
}

/** A row that names both the part number and the quantity is the sheet's header, wherever it sits under the title block. */
export function isBomHeader(cells: string[]): boolean {
  const found = bomColumns(cells.filter(Boolean));
  return !!found.partNumber && !!found.qty;
}

export type BomSheetRow = {
  /** The first sheet row it came from, counted from the header. */
  row: number;
  partNumber: string;
  description: string;
  qty: number;
  refDes: string | null;
  /** What the sheet says about who supplies it; null when it does not say. */
  supplied: boolean | null;
};

/** Who supplies a line, from what the sheet's column says. */
function suppliedBy(value: string, customer: string | null): boolean | null {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  const first = (customer ?? "").trim().toLowerCase().split(/\s+/)[0];
  if (/customer|consign|cfm|free.?issue|furnish|client/.test(v) || (first.length > 2 && v.includes(first))) return true;
  return false;
}

/**
 * The sheet's lines. A part listed on several lines (one per reference) is
 * one line here, its quantities added. Lines with no part number are passed
 * over; a line with no usable quantity is a problem to fix in the sheet.
 */
export function readBomRows(sheet: Sheet, cols: BomColumns, customer: string | null = null): { rows: BomSheetRow[]; rev: string | null; problems: string[] } {
  const problems: string[] = [];
  if (!cols.partNumber) problems.push("Pick the column that holds the part number.");
  if (!cols.qty) problems.push("Pick the column that holds the quantity per assembly.");
  const byPart = new Map<string, BomSheetRow>();
  const revs = new Set<string>();
  if (cols.partNumber && cols.qty) {
    sheet.rows.forEach((r, i) => {
      const partNumber = (r[cols.partNumber as string] ?? "").trim();
      if (!partNumber) return;
      const qty = toNumber(r[cols.qty as string]);
      if (qty === undefined || !(qty > 0)) {
        problems.push(`Row ${i + 2}: ${partNumber} has no quantity.`);
        return;
      }
      if (cols.rev && r[cols.rev]?.trim()) revs.add(r[cols.rev].trim());
      const refDes = cols.refDes ? (r[cols.refDes] ?? "").trim() || null : null;
      const supplied = cols.supplied ? suppliedBy(r[cols.supplied] ?? "", customer) : null;
      const key = partNumber.toLowerCase();
      const cur = byPart.get(key);
      if (cur) {
        cur.qty = round4(cur.qty + qty);
        if (refDes) cur.refDes = cur.refDes ? `${cur.refDes}, ${refDes}` : refDes;
        if (cur.supplied === null) cur.supplied = supplied;
      } else {
        byPart.set(key, { row: i + 2, partNumber, description: cols.description ? (r[cols.description] ?? "").trim() : "", qty: round4(qty), refDes, supplied });
      }
    });
  }
  // The revision: a column that says the same on every line, else "Rev C" in the lines above the header.
  let rev: string | null = revs.size === 1 ? [...revs][0] : null;
  if (!rev && sheet.preamble) rev = sheet.preamble.match(/\brev(?:ision)?\.?\s*[:#-]?\s*([A-Za-z0-9.]{1,6})\b/i)?.[1] ?? null;
  if (!rev) rev = sheet.name.match(/\brev(?:ision)?[\s._-]*([A-Za-z0-9.]{1,6})(?:\.[a-z]+)?$/i)?.[1]?.replace(/\.(csv|xlsx?|tsv)$/i, "") ?? null;
  return { rows: [...byPart.values()], rev, problems };
}

export type BomMatch = BomSheetRow & {
  /** The part here this line is, and how it was found. */
  match: { itemId: string; sku: string; name: string; how: "their number" | "your part number" | "a vendor's part number"; supplied: boolean } | null;
};

/** Find each line's part: the number this customer uses for it, the part number here, then a vendor's part number. */
export async function matchBomRows(db: DbOrTx, orgId: string, customerId: string | null, rows: BomSheetRow[]): Promise<BomMatch[]> {
  if (!rows.length) return [];
  const [parts, theirs, vendorNos] = await Promise.all([
    db.select({ id: items.id, sku: items.sku, name: items.name, owner: items.ownerCustomerId }).from(items).where(eq(items.orgId, orgId)),
    customerId ? db.select({ itemId: customerParts.itemId, partNumber: customerParts.partNumber }).from(customerParts).where(and(eq(customerParts.orgId, orgId), eq(customerParts.customerId, customerId))) : Promise.resolve([]),
    db.select({ itemId: vendorItems.itemId, no: vendorItems.vendorPartNo }).from(vendorItems).where(and(eq(vendorItems.orgId, orgId), sql`${vendorItems.vendorPartNo} is not null`)),
  ]);
  const byId = new Map(parts.map((p) => [p.id, p]));
  const bySku = new Map(parts.map((p) => [p.sku.toLowerCase(), p]));
  const byTheirs = new Map(theirs.map((t) => [t.partNumber.toLowerCase(), t.itemId]));
  const byVendorNo = new Map<string, string | null>();
  // A vendor part number two parts share finds neither.
  for (const v of vendorNos) {
    const k = (v.no ?? "").toLowerCase();
    if (k) byVendorNo.set(k, byVendorNo.has(k) && byVendorNo.get(k) !== v.itemId ? null : v.itemId);
  }
  return rows.map((r) => {
    const k = r.partNumber.toLowerCase();
    const viaTheirs = byTheirs.get(k);
    const viaVendor = byVendorNo.get(k);
    const hit = viaTheirs ? { p: byId.get(viaTheirs), how: "their number" as const } : bySku.get(k) ? { p: bySku.get(k), how: "your part number" as const } : viaVendor ? { p: byId.get(viaVendor), how: "a vendor's part number" as const } : null;
    return { ...r, match: hit?.p ? { itemId: hit.p.id, sku: hit.p.sku, name: hit.p.name, how: hit.how, supplied: !!hit.p.owner } : null };
  });
}

export type BomDiffLine = { kind: "added" | "removed" | "changed" | "same"; itemId: string | null; sku: string; name: string; was: number | null; now: number | null };

/** The new sheet against the revision in force: what is added, what is gone, what changed quantity. */
export function diffBom(current: { itemId: string; sku: string; name: string; qty: number }[], next: { itemId: string | null; sku: string; name: string; qty: number }[]): BomDiffLine[] {
  const out: BomDiffLine[] = [];
  const seen = new Set<string>();
  for (const n of next) {
    const was = n.itemId ? current.find((c) => c.itemId === n.itemId) : undefined;
    if (was) seen.add(was.itemId);
    out.push({ kind: !was ? "added" : Math.abs(was.qty - n.qty) > 1e-9 ? "changed" : "same", itemId: n.itemId, sku: n.sku, name: n.name, was: was?.qty ?? null, now: n.qty });
  }
  for (const c of current) if (!seen.has(c.itemId)) out.push({ kind: "removed", itemId: c.itemId, sku: c.sku, name: c.name, was: c.qty, now: null });
  const order = { changed: 0, added: 1, removed: 2, same: 3 };
  return out.sort((a, b) => order[a.kind] - order[b.kind]);
}

/** The lines of the revision in force, for the comparison. */
export async function currentBomLines(db: DbOrTx, orgId: string, itemId: string) {
  const bom = await activeBom(db, orgId, itemId);
  if (!bom) return { rev: null as string | null, lines: [] as { itemId: string; sku: string; name: string; qty: number }[] };
  const lines = await db
    .select({ itemId: bomLines.componentItemId, sku: items.sku, name: items.name, qty: bomLines.qty })
    .from(bomLines)
    .innerJoin(items, eq(items.id, bomLines.componentItemId))
    .where(eq(bomLines.bomRevisionId, bom.id))
    .orderBy(asc(bomLines.position));
  return { rev: bom.rev, lines: lines.map((l) => ({ ...l, qty: Number(l.qty) })) };
}

/** The next revision letter after the ones a part has: A, B, C; after Z, the count. */
export function nextRev(existing: string[]): string {
  const letters = existing.map((r) => r.trim().toUpperCase()).filter((r) => /^[A-Z]$/.test(r));
  if (!existing.length) return "A";
  if (!letters.length) return String(existing.length + 1);
  const top = letters.sort().at(-1) as string;
  return top === "Z" ? String(existing.length + 1) : String.fromCharCode(top.charCodeAt(0) + 1);
}

/** use: it is this part here. supplied: a new part the customer sends. buy: a new part bought. skip: leave the line out. */
export type BomDecision = { partNumber: string; description: string; qty: number; refDes: string | null; action: "use" | "supplied" | "buy" | "skip"; itemId?: string | null };

/**
 * Save the sheet as the part's new revision. The revision in force becomes
 * obsolete; it stays on file, and on the jobs that were built to it.
 */
export async function saveBomRevision(db: DbOrTx, actor: Actor, input: { itemId: string; customerId: string | null; rev: string; filename?: string | null; notes?: string | null; overheadPct?: number; lines: BomDecision[] }) {
  const [parent] = await db.select().from(items).where(and(eq(items.id, input.itemId), eq(items.orgId, actor.orgId)));
  if (!parent) throw new BomImportError("Part not found");
  if (parent.type !== "make" && parent.type !== "phantom") throw new BomImportError(`${parent.sku} is not made here, so it has no bill of materials.`);
  const rev = input.rev.trim();
  if (!rev) throw new BomImportError("Give the revision a letter or number.");
  const revs = await db.select().from(bomRevisions).where(and(eq(bomRevisions.orgId, actor.orgId), eq(bomRevisions.itemId, parent.id))).orderBy(asc(bomRevisions.createdAt));
  if (revs.some((r) => r.rev.toLowerCase() === rev.toLowerCase())) throw new BomImportError(`${parent.sku} already has a revision ${rev}. Give this one another letter, such as ${nextRev(revs.map((r) => r.rev))}.`);
  const lines = input.lines.filter((l) => l.action !== "skip");
  if (!lines.length) throw new BomImportError("Every line is left out: there is nothing to save.");
  const customer = input.customerId ? (await db.select({ id: customers.id, name: customers.name }).from(customers).where(and(eq(customers.id, input.customerId), eq(customers.orgId, actor.orgId))))[0] : null;
  if (input.customerId && !customer) throw new BomImportError("Customer not found");

  const before = revs.find((r) => r.status === "active") ?? revs.at(-1) ?? null;
  const beforeLines = before ? await db.select().from(bomLines).where(eq(bomLines.bomRevisionId, before.id)) : [];
  let created = 0;
  // A new part the customer supplies starts in the place kept for customers' parts, when the shop has one.
  const [theirPlace] = lines.some((l) => l.action === "supplied")
    ? await db.select({ id: locations.id }).from(locations).where(and(eq(locations.orgId, actor.orgId), eq(locations.type, "customer"), eq(locations.active, true))).orderBy(asc(locations.code)).limit(1)
    : [];
  const components: { itemId: string; qty: number; refDes: string | null }[] = [];
  for (const l of lines) {
    const qty = round4(Number(l.qty));
    if (!(qty > 0)) throw new BomImportError(`${l.partNumber}: the quantity must be more than zero.`);
    let itemId: string;
    if (l.action === "use") {
      const [it] = l.itemId ? await db.select({ id: items.id, sku: items.sku }).from(items).where(and(eq(items.id, l.itemId), eq(items.orgId, actor.orgId))) : [];
      if (!it) throw new BomImportError(`${l.partNumber}: the part it was matched to is not there any more. Check the sheet again.`);
      itemId = it.id;
      // Remember what this customer calls it, so their next sheet finds it by itself.
      if (customer && it.sku.toLowerCase() !== l.partNumber.toLowerCase()) {
        await db.insert(customerParts).values({ orgId: actor.orgId, customerId: customer.id, itemId: it.id, partNumber: l.partNumber, description: l.description || null }).onConflictDoNothing();
      }
    } else {
      if (l.action === "supplied" && !customer) throw new BomImportError(`${l.partNumber}: say whose bill of materials this is before marking a part as supplied by the customer.`);
      const [clash] = await db.select({ id: items.id }).from(items).where(and(eq(items.orgId, actor.orgId), sql`lower(${items.sku}) = ${l.partNumber.toLowerCase()}`));
      if (clash) throw new BomImportError(`${l.partNumber} is already a part here. Check the sheet again and it will be matched.`);
      const [it] = await db
        .insert(items)
        .values({ orgId: actor.orgId, sku: l.partNumber, name: l.description || l.partNumber, type: "buy", uom: "ea", ...(l.action === "supplied" ? { ownerCustomerId: (customer as { id: string }).id, defaultLocationId: theirPlace?.id ?? null } : {}) })
        .returning();
      itemId = it.id;
      created++;
      await audit(db, { ...actor, action: "item.create", entityType: "item", entityId: it.id, data: { from: "bom", parent: parent.sku } });
    }
    if (itemId === parent.id) throw new BomImportError(`${l.partNumber} is ${parent.sku} itself: a part cannot be on its own bill of materials.`);
    const dup = components.find((c) => c.itemId === itemId);
    if (dup) {
      dup.qty = round4(dup.qty + qty);
      if (l.refDes) dup.refDes = dup.refDes ? `${dup.refDes}, ${l.refDes}` : l.refDes;
    } else components.push({ itemId, qty, refDes: l.refDes });
  }

  if (before) await db.update(bomRevisions).set({ status: "obsolete", updatedAt: new Date() }).where(and(eq(bomRevisions.itemId, parent.id), eq(bomRevisions.status, "active")));
  const [saved] = await db
    .insert(bomRevisions)
    .values({ orgId: actor.orgId, itemId: parent.id, rev, status: "active", effectiveFrom: new Date(), source: input.filename?.trim() || null, notes: input.notes?.trim() || null })
    .returning();
  await db.insert(bomLines).values(
    components.map((c, i) => {
      // A part that was on the revision before keeps the step it is used at and its scrap allowance.
      const was = beforeLines.find((b) => b.componentItemId === c.itemId);
      return { orgId: actor.orgId, bomRevisionId: saved.id, componentItemId: c.itemId, qty: c.qty, refDes: c.refDes, position: (i + 1) * 10, opSeq: was?.opSeq ?? null, scrapPct: was?.scrapPct ?? 0 };
    }),
  );
  try {
    await refreshStandardCost(db, actor.orgId, parent.id, { overheadPct: input.overheadPct ?? 0 });
  } catch {
    // The roll-up walks the whole tree: it fails only when a part ends up inside itself.
    throw new BomImportError(`This bill of materials would put ${parent.sku} inside itself, through one of its parts. Check the sheet.`);
  }
  await audit(db, { ...actor, action: "bom.import", entityType: "item", entityId: parent.id, data: { rev, lines: components.length, created, from: input.filename ?? null, replaced: before?.rev ?? null } });
  return { revId: saved.id, rev, lines: components.length, created, replaced: before?.rev ?? null };
}
