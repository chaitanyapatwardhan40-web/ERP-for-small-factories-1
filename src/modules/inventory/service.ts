import { and, desc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { inventoryTransactions, items, locations, lots, type TxnType } from "@/lib/db/schema";
import { round4 } from "@/lib/money";
import { postEvent } from "@/modules/books/service";

export class StockError extends Error {}

export async function onHand(db: DbOrTx, orgId: string, itemId: string, locationId?: string) {
  const conds = [eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.itemId, itemId)];
  if (locationId) conds.push(eq(inventoryTransactions.locationId, locationId));
  const [row] = await db
    .select({ qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
    .from(inventoryTransactions)
    .where(and(...conds));
  return round4(row?.qty ?? 0);
}

export type MoveInput = {
  orgId: string;
  userId?: string | null;
  itemId: string;
  locationId: string;
  /** Signed quantity. */
  qty: number;
  type: TxnType;
  /** Required for inbound movements that carry a cost (receipt, return). */
  unitCost?: number;
  lotNumber?: string | null;
  refType?: string;
  refId?: string;
  memo?: string;
  date?: string;
  /** Posting-rule event; omit for cost-neutral moves between locations. */
  glEvent?: string | null;
  allowNegative?: boolean;
  /**
   * Take the lot exactly as given, "no lot" included. Without it, stock going
   * out with no lot named comes from whatever is there: see takeFrom.
   */
  exactLot?: boolean;
};

/**
 * Where stock going out with no lot named comes from: what is kept without a
 * lot first, then lots oldest first. Whatever the shelf does not cover stays
 * without a lot (a movement allowed below zero).
 */
async function takeFrom(db: DbOrTx, orgId: string, itemId: string, locationId: string, need: number): Promise<{ lot: string | null; qty: number }[]> {
  const held = await db
    .select({
      lot: inventoryTransactions.lotNumber,
      qty: sql<number>`sum(${inventoryTransactions.qty})`.mapWith(Number),
      first: sql<string>`min(${inventoryTransactions.postedAt})`,
    })
    .from(inventoryTransactions)
    .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.itemId, itemId), eq(inventoryTransactions.locationId, locationId)))
    .groupBy(inventoryTransactions.lotNumber)
    .having(sql`sum(${inventoryTransactions.qty}) > 0.00001`);
  if (!held.some((h) => h.lot)) return [{ lot: null, qty: need }];
  const order = [...held].sort((a, b) => (a.lot === null ? -1 : b.lot === null ? 1 : String(a.first).localeCompare(String(b.first)) || a.lot.localeCompare(b.lot)));
  const out: { lot: string | null; qty: number }[] = [];
  let left = round4(need);
  for (const h of order) {
    if (left <= 1e-9) break;
    const take = round4(Math.min(left, h.qty));
    if (take <= 0) continue;
    out.push({ lot: h.lot, qty: take });
    left = round4(left - take);
  }
  if (left > 1e-9) {
    const none = out.find((p) => p.lot === null);
    if (none) none.qty = round4(none.qty + left);
    else out.push({ lot: null, qty: left });
  }
  return out;
}

/**
 * Record one stock movement. Inbound movements with a cost update the item's
 * moving weighted-average cost; outbound movements are valued at the current
 * average. When glEvent is given, the same transaction posts the ledger.
 */
export async function moveStock(db: DbOrTx, input: MoveInput) {
  const qty = round4(input.qty);
  if (qty === 0) throw new StockError("Quantity cannot be zero");
  const [item] = await db
    .select()
    .from(items)
    .where(and(eq(items.orgId, input.orgId), eq(items.id, input.itemId)));
  if (!item) throw new StockError("Item not found");
  const [loc] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, input.orgId), eq(locations.id, input.locationId)));
  if (!loc) throw new StockError("Location not found");

  const totalOnHand = await onHand(db, input.orgId, input.itemId);
  // A customer's own part is counted, never valued: it moves at no cost and nothing reaches the ledger.
  const supplied = !!item.ownerCustomerId;
  let unitCost: number;
  if (supplied) {
    unitCost = 0;
    if (qty < 0 && !input.allowNegative) {
      const here = await onHand(db, input.orgId, input.itemId, input.locationId);
      if (here + qty < -1e-9) throw new StockError(`Only ${here} ${item.uom} of ${item.sku} on hand at this location`);
    }
  } else if (qty > 0 && input.unitCost !== undefined && input.type !== "move_in") {
    unitCost = round4(input.unitCost);
    const newQty = totalOnHand + qty;
    const newAvg =
      newQty > 0 && totalOnHand > 0
        ? (totalOnHand * Number(item.avgCost) + qty * unitCost) / newQty
        : unitCost;
    await db
      .update(items)
      .set({ avgCost: round4(newAvg), lastCost: unitCost, updatedAt: new Date() })
      .where(eq(items.id, item.id));
  } else {
    unitCost = round4(input.unitCost ?? Number(item.avgCost) ?? 0);
    if (qty < 0 && !input.allowNegative) {
      const here = await onHand(db, input.orgId, input.itemId, input.locationId);
      if (here + qty < -1e-9) {
        throw new StockError(`Only ${here} ${item.uom} of ${item.sku} on hand at this location`);
      }
    }
  }

  let journalEntryId: string | null = null;
  if (input.glEvent && !supplied) {
    journalEntryId = await postEvent(db, {
      orgId: input.orgId,
      event: input.glEvent,
      amount: round4(Math.abs(qty) * unitCost),
      date: input.date ?? new Date().toISOString().slice(0, 10),
      memo: input.memo ?? `${item.sku} x ${qty}`,
      sourceType: input.refType,
      sourceId: input.refId,
    });
  }

  // Out with no lot named: split across the lots on the shelf, so no lot is left below zero while another holds the stock.
  const pieces = qty < 0 && !input.lotNumber && !input.exactLot ? await takeFrom(db, input.orgId, input.itemId, input.locationId, -qty) : [{ lot: input.lotNumber ?? null, qty: Math.abs(qty) }];
  const txns = await db
    .insert(inventoryTransactions)
    .values(
      pieces.map((p) => ({
        orgId: input.orgId,
        itemId: input.itemId,
        locationId: input.locationId,
        lotNumber: p.lot,
        qty: qty < 0 ? -p.qty : p.qty,
        unitCost,
        type: input.type,
        refType: input.refType,
        refId: input.refId,
        memo: input.memo,
        createdBy: input.userId ?? null,
        journalEntryId,
      })),
    )
    .returning();
  // A lot coming in gets its own record the first time it is seen: that is where its cert is kept.
  if (qty > 0 && input.lotNumber && input.type !== "move_in") {
    const day = input.date ?? new Date().toISOString().slice(0, 10);
    await db
      .insert(lots)
      .values({ orgId: input.orgId, itemId: input.itemId, lotNumber: input.lotNumber, receivedAt: day, qtyReceived: qty })
      .onConflictDoUpdate({ target: [lots.orgId, lots.itemId, lots.lotNumber], set: { qtyReceived: sql`${lots.qtyReceived} + ${qty}`, updatedAt: new Date() } });
  }
  return { txn: txns[0], txns, unitCost, value: round4(Math.abs(qty) * unitCost) };
}

/** Transfer between two locations; cost-neutral, no ledger entry. */
export async function transferStock(
  db: DbOrTx,
  input: { orgId: string; userId?: string | null; itemId: string; fromLocationId: string; toLocationId: string; qty: number; lotNumber?: string | null; memo?: string; allowNegative?: boolean },
) {
  const out = await moveStock(db, { ...input, locationId: input.fromLocationId, qty: -Math.abs(input.qty), type: "move_out", refType: "transfer" });
  // Each lot arrives as the lot it left as.
  for (const t of out.txns) {
    await moveStock(db, { ...input, locationId: input.toLocationId, qty: Math.abs(Number(t.qty)), lotNumber: t.lotNumber, type: "move_in", unitCost: out.unitCost, refType: "transfer", refId: out.txn.id });
  }
}

/** On-hand and ledger value per item. Value = sum(qty * unit cost) = GL inventory. */
export async function stockSummary(db: DbOrTx, orgId: string) {
  return db
    .select({
      itemId: items.id,
      sku: items.sku,
      name: items.name,
      type: items.type,
      uom: items.uom,
      avgCost: items.avgCost,
      standardCost: items.standardCost,
      salesPrice: items.salesPrice,
      category: items.category,
      reorderPoint: items.reorderPoint,
      reorderQty: items.reorderQty,
      /** Set when the part is a customer's own: counted, never valued. */
      ownerCustomerId: items.ownerCustomerId,
      onHand: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number),
      value: sql<number>`coalesce(sum(${inventoryTransactions.qty} * ${inventoryTransactions.unitCost}), 0)`.mapWith(Number),
    })
    .from(items)
    .leftJoin(
      inventoryTransactions,
      and(eq(inventoryTransactions.itemId, items.id), eq(inventoryTransactions.orgId, orgId)),
    )
    .where(eq(items.orgId, orgId))
    .groupBy(items.id)
    .orderBy(items.sku);
}

export async function stockByLocation(db: DbOrTx, orgId: string, itemId: string) {
  return db
    .select({
      locationId: locations.id,
      code: locations.code,
      name: locations.name,
      lotNumber: inventoryTransactions.lotNumber,
      onHand: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number),
    })
    .from(inventoryTransactions)
    .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
    .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.itemId, itemId)))
    .groupBy(locations.id, inventoryTransactions.lotNumber)
    .having(sql`abs(sum(${inventoryTransactions.qty})) > 0.00001`);
}

export async function inventoryLedgerValue(db: DbOrTx, orgId: string) {
  const [row] = await db
    .select({
      value: sql<number>`coalesce(sum(${inventoryTransactions.qty} * ${inventoryTransactions.unitCost}), 0)`.mapWith(Number),
    })
    .from(inventoryTransactions)
    .where(eq(inventoryTransactions.orgId, orgId));
  return round4(row?.value ?? 0);
}

export async function recentTransactions(db: DbOrTx, orgId: string, limit = 100) {
  return db
    .select({
      id: inventoryTransactions.id,
      postedAt: inventoryTransactions.postedAt,
      sku: items.sku,
      itemName: items.name,
      location: locations.code,
      qty: inventoryTransactions.qty,
      unitCost: inventoryTransactions.unitCost,
      type: inventoryTransactions.type,
      refType: inventoryTransactions.refType,
      refId: inventoryTransactions.refId,
      lotNumber: inventoryTransactions.lotNumber,
      memo: inventoryTransactions.memo,
    })
    .from(inventoryTransactions)
    .innerJoin(items, eq(items.id, inventoryTransactions.itemId))
    .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
    .where(eq(inventoryTransactions.orgId, orgId))
    .orderBy(desc(inventoryTransactions.postedAt))
    .limit(limit);
}
