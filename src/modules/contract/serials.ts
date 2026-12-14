import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { bomRevisions, customers, items, serials, shipmentLines, shipments, workOrders } from "@/lib/db/schema";
import { audit } from "@/lib/audit";

/**
 * Serial numbers. A part marked for them gets one number per finished unit
 * when its job is completed. A unit is on the shelf until it is packed on a
 * shipment line, and shipped when that shipment ships; the certificate lists
 * the numbers that left. Numbers are never reused for the same part.
 */
export class SerialError extends Error {}
type Actor = { orgId: string; userId: string };

/** The text before the last run of digits, the number, and how wide it is written: HX2-0012 is "HX2-", 12, 4. */
export function splitSerial(s: string): { prefix: string; n: number; width: number } | null {
  const m = s.match(/^(.*?)(\d+)$/);
  return m ? { prefix: m[1], n: Number(m[2]), width: m[2].length } : null;
}

const write = (prefix: string, n: number, width: number) => `${prefix}${String(n).padStart(width, "0")}`;

/** A run of numbers from the first: HX2-0011 and 3 give HX2-0011, HX2-0012, HX2-0013. */
export function serialRun(first: string, count: number): string[] {
  const f = first.trim();
  if (count <= 0) return [];
  if (count === 1) return [f];
  const p = splitSerial(f);
  if (!p) throw new SerialError(`"${f}" does not end in a number, so the next ones cannot be counted up from it. End it in digits, or type every number.`);
  return Array.from({ length: count }, (_, i) => write(p.prefix, p.n + i, p.width));
}

/** What was typed, pasted or scanned: one number per line, or separated by commas, semicolons or spaces. */
export function parseSerials(text: string | null | undefined): string[] {
  return [...new Set((text ?? "").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))];
}

/** A list written short: numbers that run on from each other read as a range. HX2-0011 to HX2-0022, HX2-0030. */
export function serialWords(list: string[]): string {
  const sorted = [...list].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const out: string[] = [];
  let start: string | null = null;
  let prev: string | null = null;
  const flush = () => {
    if (start === null || prev === null) return;
    out.push(start === prev ? start : `${start} to ${prev}`);
  };
  for (const s of sorted) {
    const a = prev ? splitSerial(prev) : null;
    const b = splitSerial(s);
    if (prev && a && b && a.prefix === b.prefix && a.width === b.width && b.n === a.n + 1) {
      prev = s;
      continue;
    }
    flush();
    start = prev = s;
  }
  flush();
  return out.join(", ");
}

/** The next number for a part: one after the highest it has, written the same way; its first is SKU-0001. */
export async function nextSerial(db: DbOrTx, orgId: string, itemId: string): Promise<string> {
  const [it] = await db.select({ sku: items.sku }).from(items).where(and(eq(items.id, itemId), eq(items.orgId, orgId)));
  const rows = await db.select({ serial: serials.serial }).from(serials).where(and(eq(serials.orgId, orgId), eq(serials.itemId, itemId))).orderBy(desc(serials.createdAt), desc(serials.serial)).limit(500);
  if (!rows.length) return `${it?.sku ?? "SN"}-0001`;
  // Follow the way the latest one is written, and go past the highest number written that way.
  const latest = rows.map((r) => splitSerial(r.serial)).find((p) => p);
  if (!latest) return `${it?.sku ?? "SN"}-0001`;
  let top = latest.n;
  for (const r of rows) {
    const p = splitSerial(r.serial);
    if (p && p.prefix === latest.prefix && p.n > top) top = p.n;
  }
  return write(latest.prefix, top + 1, latest.width);
}

/**
 * The numbers the good units of a job will get, checked before anything is
 * posted. With `serials`, those are the numbers (one per unit); otherwise
 * they count up from `first`, or from the part's next number.
 */
export async function serialsFor(db: DbOrTx, orgId: string, input: { itemId: string; count: number; serials?: string[] | null; first?: string | null }): Promise<string[]> {
  const count = Number(input.count);
  if (!Number.isInteger(count) || count < 0) throw new SerialError("A part with serial numbers is finished in whole units.");
  if (!count) return [];
  let list: string[];
  if (input.serials?.length) {
    list = [...new Set(input.serials.map((s) => s.trim()).filter(Boolean))];
    if (list.length !== count) throw new SerialError(`${count} good ${count === 1 ? "unit needs" : "units need"} ${count} serial ${count === 1 ? "number" : "numbers"}; ${list.length} given. Leave the list empty to count up from the first number.`);
  } else {
    list = serialRun(input.first?.trim() || (await nextSerial(db, orgId, input.itemId)), count);
  }
  const taken = await db.select({ serial: serials.serial }).from(serials).where(and(eq(serials.orgId, orgId), eq(serials.itemId, input.itemId), inArray(serials.serial, list)));
  if (taken.length) throw new SerialError(`${taken.length === 1 ? "Serial number" : "Serial numbers"} ${serialWords(taken.map((t) => t.serial))} ${taken.length === 1 ? "is" : "are"} already on this part. A number is used once.`);
  return list;
}

/** Number the good units a job finished, with the numbers serialsFor checked. */
export async function numberUnits(db: DbOrTx, actor: Actor, input: { workOrderId: string; itemId: string; lotNumber: string | null; list: string[] }) {
  if (!input.list.length) return [];
  await db.insert(serials).values(input.list.map((serial) => ({ orgId: actor.orgId, itemId: input.itemId, serial, workOrderId: input.workOrderId, lotNumber: input.lotNumber })));
  await audit(db, { ...actor, action: "serial.number", entityType: "wo", entityId: input.workOrderId, data: { count: input.list.length, first: input.list[0], last: input.list[input.list.length - 1] } });
  return input.list;
}

/** Units of a part on the shelf: numbered and on no shipment line. Oldest first; one lot's when a lot is named. */
export async function serialsOnShelf(db: DbOrTx, orgId: string, itemId: string, lot?: string | null) {
  return db
    .select({ id: serials.id, serial: serials.serial, lotNumber: serials.lotNumber })
    .from(serials)
    .where(and(eq(serials.orgId, orgId), eq(serials.itemId, itemId), isNull(serials.shipmentLineId), isNull(serials.shippedAt), lot ? eq(serials.lotNumber, lot) : undefined))
    .orderBy(asc(serials.createdAt), sql`${serials.serial} asc`);
}

/**
 * Tie units to a shipment line. The numbers named go on it; whatever the line's
 * quantity still lacks is filled with the oldest units on the shelf, from the
 * line's lot first. Returns the numbers now on the line. Fewer than the
 * quantity only when the shelf holds units that were never numbered.
 */
export async function packSerials(db: DbOrTx, orgId: string, line: { id: string; itemId: string; qty: number; lotNumber: string | null }, named: string[] = []) {
  const want = Math.floor(Number(line.qty) + 1e-9);
  const onLine = await db.select({ id: serials.id, serial: serials.serial, lotNumber: serials.lotNumber }).from(serials).where(and(eq(serials.orgId, orgId), eq(serials.shipmentLineId, line.id)));
  const names = [...new Set(named.map((s) => s.trim()).filter(Boolean))].filter((s) => !onLine.some((o) => o.serial === s));
  if (onLine.length + names.length > want) throw new SerialError(`${onLine.length + names.length} serial numbers for ${want} to ship. Name as many as are going, or fewer and the oldest on the shelf fill the rest.`);
  const shelf = await serialsOnShelf(db, orgId, line.itemId);
  const take: typeof shelf = [];
  for (const s of names) {
    const hit = shelf.find((x) => x.serial === s);
    if (!hit) {
      const [known] = await db.select({ shippedAt: serials.shippedAt, line: serials.shipmentLineId }).from(serials).where(and(eq(serials.orgId, orgId), eq(serials.itemId, line.itemId), eq(serials.serial, s)));
      throw new SerialError(known ? `Serial number ${s} ${known.shippedAt ? "has already shipped" : "is packed on another shipment"}.` : `Serial number ${s} is not one of this part's.`);
    }
    take.push(hit);
  }
  const rest = shelf.filter((x) => !take.includes(x));
  // The line's own lot first, then the oldest.
  const pool = line.lotNumber ? [...rest.filter((x) => x.lotNumber === line.lotNumber), ...rest.filter((x) => x.lotNumber !== line.lotNumber)] : rest;
  for (const x of pool) {
    if (onLine.length + take.length >= want) break;
    take.push(x);
  }
  if (take.length) await db.update(serials).set({ shipmentLineId: line.id, updatedAt: new Date() }).where(inArray(serials.id, take.map((t) => t.id)));
  return [...onLine, ...take];
}

/** The numbers on each of a shipment's lines. */
export async function serialsOnShipment(db: DbOrTx, orgId: string, shipmentId: string): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ lineId: shipmentLines.id, serial: serials.serial })
    .from(serials)
    .innerJoin(shipmentLines, eq(shipmentLines.id, serials.shipmentLineId))
    .where(and(eq(serials.orgId, orgId), eq(shipmentLines.shipmentId, shipmentId)))
    .orderBy(sql`${serials.serial} asc`);
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.lineId, [...(out.get(r.lineId) ?? []), r.serial]);
  for (const [k, v] of out) out.set(k, v.sort((a, b) => a.localeCompare(b, "en", { numeric: true })));
  return out;
}

/** The numbers a job gave its units. */
export async function serialsOfJob(db: DbOrTx, orgId: string, workOrderId: string) {
  const rows = await db.select({ id: serials.id, serial: serials.serial, shippedAt: serials.shippedAt, lineId: serials.shipmentLineId }).from(serials).where(and(eq(serials.orgId, orgId), eq(serials.workOrderId, workOrderId)));
  return rows.sort((a, b) => a.serial.localeCompare(b.serial, "en", { numeric: true }));
}

export type SerialRow = {
  id: string;
  serial: string;
  itemId: string;
  sku: string;
  name: string;
  lot: string | null;
  woId: string | null;
  woNumber: string | null;
  madeOn: Date | null;
  bomRev: string | null;
  /** shelf: made and here. packed: on a shipment not yet shipped. shipped: gone. */
  state: "shelf" | "packed" | "shipped";
  shipmentId: string | null;
  shipmentNumber: string | null;
  shippedAt: Date | null;
  customer: string | null;
};

/** Units by number, newest first; a search looks at the number and the part. */
export async function listSerials(db: DbOrTx, orgId: string, opts: { q?: string; id?: string; itemId?: string; limit?: number } = {}): Promise<SerialRow[]> {
  const q = opts.q?.trim();
  const rows = await db
    .select({
      s: serials,
      sku: items.sku,
      name: items.name,
      woNumber: workOrders.number,
      madeOn: workOrders.completedAt,
      bomRev: bomRevisions.rev,
      shipmentId: shipments.id,
      shipmentNumber: shipments.number,
      shipStatus: shipments.status,
      customer: customers.name,
    })
    .from(serials)
    .innerJoin(items, eq(items.id, serials.itemId))
    .leftJoin(workOrders, eq(workOrders.id, serials.workOrderId))
    .leftJoin(bomRevisions, eq(bomRevisions.id, workOrders.bomRevisionId))
    .leftJoin(shipmentLines, eq(shipmentLines.id, serials.shipmentLineId))
    .leftJoin(shipments, eq(shipments.id, shipmentLines.shipmentId))
    .leftJoin(customers, eq(customers.id, shipments.customerId))
    .where(
      and(
        eq(serials.orgId, orgId),
        opts.id ? eq(serials.id, opts.id) : undefined,
        opts.itemId ? eq(serials.itemId, opts.itemId) : undefined,
        q ? sql`(${serials.serial} ilike ${`%${q}%`} or ${items.sku} ilike ${`%${q}%`})` : undefined,
      ),
    )
    .orderBy(desc(serials.createdAt), sql`${serials.serial} desc`)
    .limit(opts.limit ?? 200);
  return rows.map((r) => ({
    id: r.s.id,
    serial: r.s.serial,
    itemId: r.s.itemId,
    sku: r.sku,
    name: r.name,
    lot: r.s.lotNumber,
    woId: r.s.workOrderId,
    woNumber: r.woNumber,
    madeOn: r.madeOn,
    bomRev: r.bomRev,
    state: r.s.shippedAt ? "shipped" : r.s.shipmentLineId ? "packed" : "shelf",
    shipmentId: r.shipmentId,
    shipmentNumber: r.shipmentNumber,
    shippedAt: r.s.shippedAt,
    customer: r.customer,
  }));
}

/** How many units are numbered, and how many of them are still here. */
export async function serialCounts(db: DbOrTx, orgId: string, itemId?: string) {
  const [row] = await db
    .select({ all: sql<number>`count(*)`.mapWith(Number), here: sql<number>`count(*) filter (where ${serials.shippedAt} is null)`.mapWith(Number) })
    .from(serials)
    .where(and(eq(serials.orgId, orgId), itemId ? eq(serials.itemId, itemId) : undefined));
  return { all: row?.all ?? 0, here: row?.here ?? 0 };
}
