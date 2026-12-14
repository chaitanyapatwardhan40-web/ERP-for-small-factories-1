import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, inventoryTransactions, items, locations, purchaseOrderLines, purchaseOrders, vendorItems, vendors, workOrderMaterials, workOrders } from "@/lib/db/schema";
import { round4, today as todayIso } from "@/lib/money";
import { plusDays } from "@/lib/schedule";

/**
 * What each open job still needs, and when it will have it. The shelf is
 * handed out to jobs in the order they are due (priority first), so a part
 * two jobs want goes to the earlier one. What the shelf cannot cover comes
 * from what is on order, in the order it is expected, then from a job making
 * it, and last from an order not placed yet, a lead time away. A part the
 * customer supplies is never ordered: what is short is theirs to send.
 */
export type MaterialSource = {
  qty: number;
  /** The day it is expected. */
  on: string;
  /** A purchase order, a job making it, nothing ordered or planned yet, or the customer who supplies it. */
  by: "po" | "job" | "buy" | "make" | "customer";
  /** The PO or work order number; the customer's name when they supply it. */
  ref: string | null;
  refId: string | null;
};

export type MaterialNeed = {
  itemId: string | null;
  sku: string;
  name: string;
  uom: string;
  type: string;
  /** The routing step it is used at, when the BOM says; none means it is needed before the job starts. */
  opSeq: number | null;
  /** Still to issue. */
  need: number;
  fromShelf: number;
  short: number;
  coming: MaterialSource[];
  /** The day the whole quantity is in. */
  readyOn: string;
  /** The customer who supplies it, when it is theirs. */
  suppliedBy: string | null;
};

export type JobMaterials = {
  /** Everything it still needs is on the shelf today. */
  clear: boolean;
  /** The day its last part is in; today when clear. */
  readyOn: string;
  needs: MaterialNeed[];
  /** The part it waits longest for. */
  last: MaterialNeed | null;
};

/** Something that would need material if it were a job: a quote line, an order line not yet made. */
export type Demand = { key: string; lines: { itemId: string | null; qty: number; label?: string }[] };

/** Days to wait for stock nobody has bought before, or a bought part with no lead time on file. */
export const UNKNOWN_LEAD_DAYS = 7;
/** Days to make a part with no lead time on file and no job open for it. */
export const UNKNOWN_MAKE_DAYS = 10;

const OPEN_WO = ["planned", "released", "in_progress"] as const;
const OPEN_PO = ["sent", "confirmed", "partially_received"] as const;

export async function materialsPlan(db: DbOrTx, orgId: string, opts: { today?: string; extra?: Demand[] } = {}) {
  const today = opts.today ?? todayIso();
  const [jobs, needs, shelfRows, poRows, preferred, vendorRows, extraItems] = await Promise.all([
    db
      .select({ id: workOrders.id, number: workOrders.number, itemId: workOrders.itemId, priority: workOrders.priority, due: workOrders.dueDate, qty: workOrders.qty, done: workOrders.qtyComplete, scrap: workOrders.qtyScrap })
      .from(workOrders)
      .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.status, [...OPEN_WO])))
      .orderBy(asc(workOrders.priority), sql`${workOrders.dueDate} asc nulls last`, asc(workOrders.number)),
    db
      .select({ woId: workOrderMaterials.workOrderId, itemId: workOrderMaterials.itemId, required: workOrderMaterials.qtyRequired, issued: workOrderMaterials.qtyIssued, opSeq: workOrderMaterials.opSeq })
      .from(workOrderMaterials)
      .innerJoin(workOrders, eq(workOrders.id, workOrderMaterials.workOrderId))
      .where(and(eq(workOrderMaterials.orgId, orgId), inArray(workOrders.status, [...OPEN_WO]))),
    db
      .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
      .from(inventoryTransactions)
      .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
      .where(and(eq(inventoryTransactions.orgId, orgId), ne(locations.type, "quarantine")))
      .groupBy(inventoryTransactions.itemId),
    db
      .select({
        itemId: purchaseOrderLines.itemId,
        // In the unit the part is stocked in: five bars on order are 720 inches for the jobs.
        open: sql<number>`(${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived} - ${purchaseOrderLines.qtyCancelled}) * ${purchaseOrderLines.stockFactor}`.mapWith(Number),
        on: sql<string | null>`coalesce(${purchaseOrderLines.expectedDate}, ${purchaseOrders.expectedDate})`,
        number: purchaseOrders.number,
        poId: purchaseOrders.id,
      })
      .from(purchaseOrderLines)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
      .where(and(eq(purchaseOrderLines.orgId, orgId), inArray(purchaseOrders.status, [...OPEN_PO]), eq(purchaseOrderLines.lineType, "item"), sql`${purchaseOrders.workOrderId} is null`)),
    db.select({ itemId: vendorItems.itemId, vendorId: vendorItems.vendorId, lead: vendorItems.leadTimeDays }).from(vendorItems).where(and(eq(vendorItems.orgId, orgId), eq(vendorItems.preferred, true))),
    db.select({ id: vendors.id, lead: vendors.leadTimeDays }).from(vendors).where(eq(vendors.orgId, orgId)),
    Promise.resolve((opts.extra ?? []).flatMap((d) => d.lines.map((l) => l.itemId)).filter((x): x is string => !!x)),
  ]);
  const itemIds = [...new Set([...needs.map((n) => n.itemId), ...extraItems])];
  const itemRows = itemIds.length
    ? await db
        .select({ id: items.id, sku: items.sku, name: items.name, uom: items.uom, type: items.type, lead: items.leadTimeDays, vendorId: items.preferredVendorId, ownerId: items.ownerCustomerId, owner: customers.name })
        .from(items)
        .leftJoin(customers, eq(customers.id, items.ownerCustomerId))
        .where(and(eq(items.orgId, orgId), inArray(items.id, itemIds)))
    : [];
  const item = new Map(itemRows.map((i) => [i.id, i]));
  const vendorLead = new Map(vendorRows.map((v) => [v.id, v.lead]));
  // A bought part's lead time: the preferred vendor's for that part, else the part's own, else the vendor's usual. The same rule What to buy uses.
  const leadOf = (id: string) => {
    const it = item.get(id);
    if (!it) return UNKNOWN_LEAD_DAYS;
    if (it.type === "make" || it.type === "phantom") return it.lead || UNKNOWN_MAKE_DAYS;
    const vp = preferred.find((p) => p.itemId === id);
    const vendorId = vp?.vendorId ?? it.vendorId;
    const days = vp?.lead ?? (it.lead || (vendorId ? (vendorLead.get(vendorId) ?? 0) : 0));
    return days > 0 ? days : UNKNOWN_LEAD_DAYS;
  };

  const shelf = new Map(shelfRows.map((r) => [r.itemId, Math.max(0, r.qty)]));
  // What is on order for each part, soonest first; a date already past counts as today.
  const coming = new Map<string, { left: number; on: string; number: string; poId: string }[]>();
  for (const p of poRows) {
    if (!p.itemId || p.open <= 0) continue;
    const list = coming.get(p.itemId) ?? [];
    list.push({ left: p.open, on: p.on && p.on > today ? p.on : today, number: p.number, poId: p.poId });
    coming.set(p.itemId, list);
  }
  for (const list of coming.values()) list.sort((a, b) => a.on.localeCompare(b.on));
  // Jobs making a part other jobs use.
  const making = new Map<string, { left: number; on: string; number: string; woId: string }[]>();
  for (const j of jobs) {
    const left = Number(j.qty) - Number(j.done) - Number(j.scrap);
    if (left <= 0) continue;
    const list = making.get(j.itemId) ?? [];
    list.push({ left, on: j.due && j.due > today ? j.due : plusDays(today, 1), number: j.number, woId: j.id });
    making.set(j.itemId, list);
  }
  for (const list of making.values()) list.sort((a, b) => a.on.localeCompare(b.on));

  const cover = (itemId: string | null, qty: number, label: string | undefined, self: string | null, opSeq: number | null = null): MaterialNeed => {
    const it = itemId ? item.get(itemId) : undefined;
    const need = round4(Math.max(0, qty));
    const base = { itemId, sku: it?.sku ?? label ?? "New stock", name: it?.name ?? label ?? "Stock not bought before", uom: it?.uom ?? "ea", type: it?.type ?? "buy", opSeq, need, suppliedBy: it?.ownerId ? (it.owner ?? "the customer") : null };
    if (!itemId || !it) {
      // Stock typed on an estimate and never bought: all of it has to be ordered.
      const on = plusDays(today, UNKNOWN_LEAD_DAYS);
      return { ...base, fromShelf: 0, short: need, coming: need > 0 ? [{ qty: need, on, by: "buy", ref: null, refId: null }] : [], readyOn: need > 0 ? on : today };
    }
    const have = shelf.get(itemId) ?? 0;
    const fromShelf = round4(Math.min(have, need));
    shelf.set(itemId, round4(have - fromShelf));
    let short = round4(need - fromShelf);
    const sources: MaterialSource[] = [];
    const made = it.type === "make" || it.type === "phantom";
    if (short > 0 && it.ownerId) {
      // Theirs to send. No order says when, so it is planned like stock with no lead time on file.
      sources.push({ qty: short, on: plusDays(today, UNKNOWN_LEAD_DAYS), by: "customer", ref: it.owner ?? "the customer", refId: it.ownerId });
      return { ...base, fromShelf, short, coming: sources, readyOn: sources[0].on };
    }
    if (short > 0 && !made) {
      for (const po of coming.get(itemId) ?? []) {
        if (short <= 0) break;
        const take = round4(Math.min(po.left, short));
        if (take <= 0) continue;
        po.left = round4(po.left - take);
        short = round4(short - take);
        sources.push({ qty: take, on: po.on, by: "po", ref: po.number, refId: po.poId });
      }
    }
    if (short > 0 && made) {
      for (const wo of making.get(itemId) ?? []) {
        if (short <= 0) break;
        if (wo.woId === self) continue;
        const take = round4(Math.min(wo.left, short));
        if (take <= 0) continue;
        wo.left = round4(wo.left - take);
        short = round4(short - take);
        sources.push({ qty: take, on: wo.on, by: "job", ref: wo.number, refId: wo.woId });
      }
    }
    if (short > 0) sources.push({ qty: short, on: plusDays(today, Math.max(1, leadOf(itemId))), by: made ? "make" : "buy", ref: null, refId: null });
    return { ...base, fromShelf, short: round4(need - fromShelf), coming: sources, readyOn: sources.reduce((m, s) => (s.on > m ? s.on : m), today) };
  };
  const sumUp = (list: MaterialNeed[]): JobMaterials => {
    const waiting = list.filter((n) => n.short > 0);
    const last = waiting.reduce<MaterialNeed | null>((m, n) => (!m || n.readyOn > m.readyOn ? n : m), null);
    return { clear: !waiting.length, readyOn: last?.readyOn ?? today, needs: list, last };
  };

  const byJob = new Map<string, JobMaterials>();
  for (const j of jobs) {
    const mine = needs.filter((n) => n.woId === j.id && Number(n.required) - Number(n.issued) > 1e-9);
    byJob.set(j.id, sumUp(mine.map((n) => cover(n.itemId, Number(n.required) - Number(n.issued), undefined, j.id, n.opSeq))));
  }
  // What is asked about comes after every job that exists: it gets what they leave.
  const extra = new Map<string, JobMaterials>();
  for (const d of opts.extra ?? []) extra.set(d.key, sumUp(d.lines.filter((l) => l.qty > 0).map((l) => cover(l.itemId, l.qty, l.label, null))));
  return { today, jobs: byJob, extra };
}

/** In words: where a part a job is short of comes from, and when. */
export function sourceWords(n: MaterialNeed): string {
  const s = n.coming.reduce<MaterialSource | null>((m, x) => (!m || x.on > m.on ? x : m), null);
  if (!s) return "on the shelf";
  if (s.by === "customer") return `to come from ${s.ref}`;
  if (s.by === "po") return `on ${s.ref}`;
  if (s.by === "job") return `being made on ${s.ref}`;
  return s.by === "make" ? "not on a job yet" : "not ordered yet";
}
