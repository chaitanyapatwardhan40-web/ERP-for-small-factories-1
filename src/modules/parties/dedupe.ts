import { and, eq, getTableColumns, ne, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { activities, attachments, contacts, customers, inventoryTransactions, items, vendors } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { orgTables } from "@/modules/platform/export";
import { ALIKE, addressKey, normalizeCode, normalizeEmail, normalizeName, normalizePhone, similarity } from "@/lib/similar";

export type RecordKind = "customer" | "vendor" | "item";

/** Rows of a raw query, whichever driver answered. */
const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? (res as T[]) : ((res as { rows?: T[] }).rows ?? []));

export type Match = { id: string; code: string; name: string; reason: string; score: number };

export type PartyProbe = { name?: string | null; email?: string | null; phone?: string | null; line1?: string | null; postalCode?: string | null };
export type ItemProbe = { sku?: string | null; name?: string | null };

/**
 * Customers or vendors that look like the one about to be created: the same
 * email or phone, the same street and postal code, or a name that is nearly
 * the same once "Inc", "LLC" and punctuation are set aside.
 */
export async function findSimilarParties(db: DbOrTx, orgId: string, kind: "customer" | "vendor", probe: PartyProbe, excludeId?: string): Promise<Match[]> {
  const table = kind === "customer" ? customers : vendors;
  const rows = await db.select().from(table).where(and(eq(table.orgId, orgId), excludeId ? ne(table.id, excludeId) : undefined));
  const email = normalizeEmail(probe.email);
  const phone = normalizePhone(probe.phone);
  const addr = addressKey(probe);
  const out: Match[] = [];
  for (const r of rows) {
    const address = kind === "customer" ? (r as typeof customers.$inferSelect).billingAddress : (r as typeof vendors.$inferSelect).address;
    const reasons: { reason: string; score: number }[] = [];
    if (email && normalizeEmail(r.email) === email) reasons.push({ reason: "same email", score: 1 });
    if (phone && phone.length >= 7 && normalizePhone(r.phone) === phone) reasons.push({ reason: "same phone", score: 0.95 });
    if (addr && addressKey(address) === addr) reasons.push({ reason: "same address", score: 0.9 });
    const s = similarity(probe.name ?? "", r.name);
    if (s >= ALIKE) reasons.push({ reason: s === 1 ? "same name" : `name ${Math.round(s * 100)}% alike`, score: s });
    if (reasons.length) {
      const best = reasons.sort((a, b) => b.score - a.score)[0];
      out.push({ id: r.id, code: r.code, name: r.name, reason: reasons.map((x) => x.reason).join(", "), score: best.score });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 5);
}

/** Items whose SKU differs only in case or punctuation, or whose name is nearly the same. */
export async function findSimilarItems(db: DbOrTx, orgId: string, probe: ItemProbe, excludeId?: string): Promise<Match[]> {
  const rows = await db.select({ id: items.id, sku: items.sku, name: items.name }).from(items).where(and(eq(items.orgId, orgId), excludeId ? ne(items.id, excludeId) : undefined));
  const code = normalizeCode(probe.sku);
  const out: Match[] = [];
  for (const r of rows) {
    const reasons: { reason: string; score: number }[] = [];
    if (code && normalizeCode(r.sku) === code) reasons.push({ reason: "same SKU, written differently", score: 1 });
    const s = similarity(probe.name ?? "", r.name);
    if (s >= ALIKE && normalizeName(probe.name).length >= 4) reasons.push({ reason: s === 1 ? "same name" : `name ${Math.round(s * 100)}% alike`, score: s });
    if (reasons.length) {
      const best = reasons.sort((a, b) => b.score - a.score)[0];
      out.push({ id: r.id, code: r.sku, name: r.name, reason: reasons.map((x) => x.reason).join(", "), score: best.score });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 5);
}

const COLUMNS: Record<RecordKind, string[]> = {
  customer: ["customerId", "ownerCustomerId"],
  vendor: ["vendorId", "preferredVendorId", "outsideVendorId"],
  item: ["itemId", "componentItemId"],
};

/**
 * Merge one record into another: every document, line, price, contact and
 * note that pointed at the dropped record now points at the kept one, then
 * the dropped record is removed. Numbers and history are kept; nothing is
 * reposted. Returns how many rows moved per table.
 */
export async function mergeRecords(db: DbOrTx, actor: { orgId: string; userId: string }, kind: RecordKind, keepId: string, dropId: string) {
  if (keepId === dropId) throw new Error("Pick a different record to merge into.");
  const table = kind === "customer" ? customers : kind === "vendor" ? vendors : items;
  const [keep] = await db.select().from(table).where(and(eq(table.id, keepId), eq(table.orgId, actor.orgId)));
  const [drop] = await db.select().from(table).where(and(eq(table.id, dropId), eq(table.orgId, actor.orgId)));
  if (!keep || !drop) throw new Error("Record not found.");

  if (kind === "item") {
    const k = keep as typeof items.$inferSelect;
    const d = drop as typeof items.$inferSelect;
    // Stock a customer owns and stock on the books are not the same thing, even under one part number.
    if ((k.ownerCustomerId ?? null) !== (d.ownerCustomerId ?? null)) throw new Error("One of these is a part a customer supplies and the other is not (or they belong to different customers). They are kept as two parts.");
    const both = rowsOf(await db.execute(sql`select d.serial from serials d join serials k on k.item_id = ${keepId} and k.serial = d.serial where d.item_id = ${dropId} limit 3`)) as { serial: string }[];
    if (both.length) throw new Error(`Both parts have a unit numbered ${both.map((b) => b.serial).join(", ")}. A serial number is used once on a part, so these cannot be merged.`);
  }
  // Rows that would collide with one the kept record already has go first.
  if (kind === "customer") {
    // A part number both customers use: the kept customer's stands.
    await db.execute(sql`delete from customer_parts d where d.customer_id = ${dropId} and exists (select 1 from customer_parts k where k.customer_id = ${keepId} and k.part_number = d.part_number)`);
  }
  if (kind === "vendor") {
    await db.execute(sql`delete from vendor_items d where d.vendor_id = ${dropId} and exists (select 1 from vendor_items k where k.vendor_id = ${keepId} and k.item_id = d.item_id)`);
  }
  if (kind === "item") {
    await db.execute(sql`delete from vendor_items d where d.item_id = ${dropId} and exists (select 1 from vendor_items k where k.item_id = ${keepId} and k.vendor_id = d.vendor_id)`);
    await db.execute(sql`delete from bom_revisions d where d.item_id = ${dropId} and exists (select 1 from bom_revisions k where k.item_id = ${keepId} and k.rev = d.rev)`);
    await db.execute(sql`delete from routings d where d.item_id = ${dropId} and exists (select 1 from routings k where k.item_id = ${keepId} and k.rev = d.rev)`);
    // A lot number both items have: the kept item's lot record stands, and takes the other's certs and quantity.
    await db.execute(sql`update attachments a set entity_id = k.id from lots d join lots k on k.item_id = ${keepId} and k.lot_number = d.lot_number where d.item_id = ${dropId} and a.entity_type = 'lot' and a.entity_id = d.id`);
    await db.execute(sql`update lots k set qty_received = k.qty_received + d.qty_received from lots d where d.item_id = ${dropId} and k.item_id = ${keepId} and k.lot_number = d.lot_number`);
    await db.execute(sql`delete from lots d where d.item_id = ${dropId} and exists (select 1 from lots k where k.item_id = ${keepId} and k.lot_number = d.lot_number)`);
  }

  const moved: Record<string, number> = {};
  for (const { name, table: t, columns } of orgTables()) {
    const cols = getTableColumns(t as PgTable) as Record<string, { name: string }>;
    for (const col of COLUMNS[kind]) {
      if (!columns.includes(col)) continue;
      const res = rowsOf(await db.execute(sql`update ${sql.identifier(name)} set ${sql.identifier(cols[col].name)} = ${keepId} where ${sql.identifier(cols[col].name)} = ${dropId} and org_id = ${actor.orgId} returning 1 as n`));
      if (res.length) moved[name] = (moved[name] ?? 0) + res.length;
    }
  }
  if (kind !== "item") {
    for (const t of [contacts, activities]) {
      await db.update(t).set({ partyId: keepId }).where(and(eq(t.orgId, actor.orgId), eq(t.partyType, kind), eq(t.partyId, dropId)));
    }
  }
  await db.update(attachments).set({ entityId: keepId }).where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, kind), eq(attachments.entityId, dropId)));

  if (kind === "item") {
    // The kept item's average cost now covers both items' stock.
    const [v] = await db
      .select({ qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number), value: sql<number>`coalesce(sum(${inventoryTransactions.qty} * ${inventoryTransactions.unitCost}), 0)`.mapWith(Number) })
      .from(inventoryTransactions)
      .where(and(eq(inventoryTransactions.orgId, actor.orgId), eq(inventoryTransactions.itemId, keepId)));
    if (v && v.qty > 0) await db.update(items).set({ avgCost: Math.round((v.value / v.qty) * 10000) / 10000, updatedAt: new Date() }).where(eq(items.id, keepId));
  }

  await db.delete(table).where(eq(table.id, dropId));
  const label = kind === "item" ? (drop as typeof items.$inferSelect).sku : (drop as typeof customers.$inferSelect).code;
  await audit(db, { ...actor, action: `${kind}.merge`, entityType: kind, entityId: keepId, data: { merged: dropId, mergedCode: label, mergedName: drop.name, moved } });
  return { keep, drop, moved };
}

/** The rows that still point at a record, by table: what a merge would move. */
export async function referenceCounts(db: DbOrTx, orgId: string, kind: RecordKind, id: string): Promise<{ table: string; count: number }[]> {
  const out: { table: string; count: number }[] = [];
  for (const { name, table: t, columns } of orgTables()) {
    const cols = getTableColumns(t as PgTable) as Record<string, { name: string }>;
    for (const col of COLUMNS[kind]) {
      if (!columns.includes(col)) continue;
      const [row] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from ${sql.identifier(name)} where ${sql.identifier(cols[col].name)} = ${id} and org_id = ${orgId}`));
      const n = Number(row?.n ?? 0);
      if (n) out.push({ table: name.replace(/_/g, " "), count: n });
    }
  }
  return out;
}
