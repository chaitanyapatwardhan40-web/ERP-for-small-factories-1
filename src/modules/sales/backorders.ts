import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, inventoryTransactions, items, orgs, purchaseOrderLines, purchaseOrders, salesOrderLines, salesOrders, vendors, workOrders } from "@/lib/db/schema";
import { today } from "@/lib/money";
import { modesOf } from "@/lib/modes";

const round4 = (n: number) => Math.round(n * 10000) / 10000;

export type Incoming = { kind: "po" | "wo"; id: string; number: string; from: string; qty: number; date: string | null; late: boolean };

export type Backorder = {
  orderId: string;
  orderNumber: string;
  customerId: string;
  customerName: string;
  promisedDate: string | null;
  lineId: string;
  itemId: string;
  sku: string;
  name: string;
  uom: string;
  /** Still to ship on this line. */
  open: number;
  /** What the shelf covers once earlier promises have been served. */
  canShip: number;
  short: number;
  unitPrice: number;
  /** Purchase orders (or work orders) already raised for the item, soonest first. */
  incoming: Incoming[];
};

export type BackorderItem = { itemId: string; sku: string; name: string; uom: string; short: number; onOrder: number; toBuy: number; nextDate: string | null; late: boolean };

/**
 * Confirmed order lines the shelf cannot fill. Stock is promised to the
 * earliest promise date first, so a line is short only by what is left after
 * every earlier line has taken its share.
 */
export async function backorders(db: DbOrTx, orgId: string, asOf: string = today()): Promise<{ lines: Backorder[]; items: BackorderItem[] }> {
  // Without work orders, something made from a recipe is put together when it ships, so it is never short itself.
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const kept: ("buy" | "make")[] = modesOf(org?.settings).make ? ["buy", "make"] : ["buy"];
  const open = await db
    .select({
      line: salesOrderLines,
      orderId: salesOrders.id,
      orderNumber: salesOrders.number,
      orderDate: salesOrders.orderDate,
      orderPromised: salesOrders.promisedDate,
      customerId: customers.id,
      customerName: customers.name,
      sku: items.sku,
      name: items.name,
      uom: items.uom,
      type: items.type,
    })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(and(eq(salesOrderLines.orgId, orgId), inArray(salesOrders.status, ["confirmed", "in_production", "partially_shipped"]), inArray(items.type, kept)))
    .orderBy(asc(sql`coalesce(${salesOrderLines.promisedDate}, ${salesOrders.promisedDate}, ${salesOrders.orderDate})`), asc(salesOrders.orderDate), asc(salesOrders.number), asc(salesOrderLines.lineNo));
  const wanted = open
    .map((r) => ({ ...r, open: round4(Number(r.line.qty) - Number(r.line.qtyShipped) - Number(r.line.qtyCancelled)) }))
    .filter((r) => r.open > 0 && r.line.itemId);
  if (!wanted.length) return { lines: [], items: [] };
  const itemIds = [...new Set(wanted.map((r) => r.line.itemId as string))];

  const shelf = await db
    .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
    .from(inventoryTransactions)
    .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.itemId, itemIds)))
    .groupBy(inventoryTransactions.itemId);
  const left = new Map(shelf.map((s) => [s.itemId, Math.max(0, s.qty)]));

  const pos = await db
    .select({ line: purchaseOrderLines, poId: purchaseOrders.id, number: purchaseOrders.number, expected: purchaseOrders.expectedDate, confirmed: purchaseOrders.confirmedDate, vendorName: vendors.name })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrderLines.orgId, orgId), inArray(purchaseOrders.status, ["sent", "confirmed", "partially_received"]), inArray(purchaseOrderLines.itemId, itemIds)));
  const wos = await db
    .select({ id: workOrders.id, number: workOrders.number, itemId: workOrders.itemId, qty: workOrders.qty, done: workOrders.qtyComplete, due: workOrders.dueDate })
    .from(workOrders)
    .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.status, ["planned", "released", "in_progress"]), inArray(workOrders.itemId, itemIds)));
  const incoming = new Map<string, Incoming[]>();
  const add = (itemId: string, i: Incoming) => incoming.set(itemId, [...(incoming.get(itemId) ?? []), i]);
  for (const p of pos) {
    // What the line still brings to the shelf, in the unit the part is stocked in.
    const qty = round4((Number(p.line.qty) - Number(p.line.qtyReceived) - Number(p.line.qtyCancelled)) * (Number(p.line.stockFactor) || 1));
    const date = p.line.expectedDate ?? p.confirmed ?? p.expected;
    if (qty > 0 && p.line.itemId) add(p.line.itemId, { kind: "po", id: p.poId, number: p.number, from: p.vendorName, qty, date, late: !!date && date < asOf });
  }
  for (const w of wos) {
    const qty = round4(Number(w.qty) - Number(w.done));
    if (qty > 0) add(w.itemId, { kind: "wo", id: w.id, number: w.number, from: "our shop", qty, date: w.due, late: !!w.due && w.due < asOf });
  }
  for (const list of incoming.values()) list.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));

  const lines: Backorder[] = [];
  for (const r of wanted) {
    const itemId = r.line.itemId as string;
    const have = left.get(itemId) ?? 0;
    const canShip = round4(Math.min(have, r.open));
    left.set(itemId, round4(have - canShip));
    const short = round4(r.open - canShip);
    if (short <= 0) continue;
    lines.push({
      orderId: r.orderId,
      orderNumber: r.orderNumber,
      customerId: r.customerId,
      customerName: r.customerName,
      promisedDate: r.line.promisedDate ?? r.orderPromised,
      lineId: r.line.id,
      itemId,
      sku: r.sku,
      name: r.name,
      uom: r.uom,
      open: r.open,
      canShip,
      short,
      unitPrice: Number(r.line.unitPrice),
      incoming: incoming.get(itemId) ?? [],
    });
  }

  const byItem = new Map<string, BackorderItem>();
  for (const l of lines) {
    const inc = incoming.get(l.itemId) ?? [];
    const cur = byItem.get(l.itemId) ?? { itemId: l.itemId, sku: l.sku, name: l.name, uom: l.uom, short: 0, onOrder: round4(inc.reduce((s, i) => s + i.qty, 0)), toBuy: 0, nextDate: inc[0]?.date ?? null, late: inc.some((i) => i.late) };
    cur.short = round4(cur.short + l.short);
    cur.toBuy = round4(Math.max(0, cur.short - cur.onOrder));
    byItem.set(l.itemId, cur);
  }
  return { lines, items: [...byItem.values()].sort((a, b) => b.toBuy - a.toBuy || b.short - a.short) };
}
