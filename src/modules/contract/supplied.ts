import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, inventoryTransactions, items, locations, workOrderMaterials, workOrders } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { round4 } from "@/lib/money";
import { moveStock } from "@/modules/inventory/service";

/**
 * Parts a customer supplies for their own builds. They are counted like any
 * other stock: received, kept by lot, picked to a job. They are never bought
 * and never valued: every movement is at no cost and none reaches the ledger
 * (moveStock sees to that from the part's owner), so the customer's property
 * stays off the company's books.
 */
export class SuppliedError extends Error {}
type Actor = { orgId: string; userId: string };

async function suppliedPart(db: DbOrTx, orgId: string, itemId: string) {
  const [row] = await db
    .select({ id: items.id, sku: items.sku, uom: items.uom, ownerCustomerId: items.ownerCustomerId, customer: customers.name })
    .from(items)
    .leftJoin(customers, eq(customers.id, items.ownerCustomerId))
    .where(and(eq(items.id, itemId), eq(items.orgId, orgId)));
  if (!row) throw new SuppliedError("Part not found");
  if (!row.ownerCustomerId) throw new SuppliedError(`${row.sku} is not a part a customer supplies. Stock you buy comes in on a purchase order.`);
  return { ...row, ownerCustomerId: row.ownerCustomerId, customer: row.customer ?? "the customer" };
}

/** The customer's parts arrive: onto the shelf at no cost, under the lot on their paperwork if there is one. */
export async function receiveFromCustomer(db: DbOrTx, actor: Actor, input: { itemId: string; qty: number; locationId: string; lotNumber?: string | null; reference?: string | null; date?: string | null }) {
  const part = await suppliedPart(db, actor.orgId, input.itemId);
  const qty = round4(Number(input.qty));
  if (!(qty > 0)) throw new SuppliedError("Quantity must be positive");
  const ref = input.reference?.trim();
  const { txn } = await moveStock(db, {
    orgId: actor.orgId,
    userId: actor.userId,
    itemId: part.id,
    locationId: input.locationId,
    qty,
    unitCost: 0,
    type: "receipt",
    lotNumber: input.lotNumber?.trim() || null,
    refType: "customer",
    refId: part.ownerCustomerId,
    memo: `From ${part.customer}${ref ? ` · ${ref}` : ""}`,
    date: input.date ?? undefined,
  });
  await audit(db, { ...actor, action: "supplied.receive", entityType: "item", entityId: part.id, data: { qty, customerId: part.ownerCustomerId, reference: ref ?? null } });
  return { txnId: txn.id, sku: part.sku, uom: part.uom, customer: part.customer, qty };
}

/** The customer's parts go back to them: what was left over, or what they asked for. */
export async function returnToCustomer(db: DbOrTx, actor: Actor, input: { itemId: string; qty: number; locationId: string; lotNumber?: string | null; reference?: string | null }) {
  const part = await suppliedPart(db, actor.orgId, input.itemId);
  const qty = round4(Number(input.qty));
  if (!(qty > 0)) throw new SuppliedError("Quantity must be positive");
  const ref = input.reference?.trim();
  await moveStock(db, {
    orgId: actor.orgId,
    userId: actor.userId,
    itemId: part.id,
    locationId: input.locationId,
    qty: -qty,
    type: "ship",
    lotNumber: input.lotNumber?.trim() || null,
    refType: "customer",
    refId: part.ownerCustomerId,
    memo: `Returned to ${part.customer}${ref ? ` · ${ref}` : ""}`,
  });
  await audit(db, { ...actor, action: "supplied.return", entityType: "item", entityId: part.id, data: { qty, customerId: part.ownerCustomerId, reference: ref ?? null } });
  return { sku: part.sku, uom: part.uom, customer: part.customer, qty };
}

export type Held = {
  itemId: string;
  sku: string;
  name: string;
  uom: string;
  customerId: string;
  customer: string;
  /** On the shelf, not counting what is in quarantine. */
  onHand: number;
  /** Still to issue to open jobs. */
  needed: number;
  /** What the open jobs need that is not here. */
  short: number;
  jobs: { id: string; number: string; need: number }[];
};

/**
 * What is held for customers: each part they supply, what is here, what open
 * jobs still need of it, and what they have yet to send. One customer's, or
 * everyone's.
 */
export async function heldForCustomers(db: DbOrTx, orgId: string, customerId?: string): Promise<Held[]> {
  const parts = await db
    .select({ id: items.id, sku: items.sku, name: items.name, uom: items.uom, customerId: items.ownerCustomerId, customer: customers.name })
    .from(items)
    .innerJoin(customers, eq(customers.id, items.ownerCustomerId))
    .where(and(eq(items.orgId, orgId), isNotNull(items.ownerCustomerId), eq(items.status, "active"), customerId ? eq(items.ownerCustomerId, customerId) : undefined))
    .orderBy(asc(customers.name), asc(items.sku));
  if (!parts.length) return [];
  const ids = parts.map((p) => p.id);
  const [shelf, needs] = await Promise.all([
    db
      .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
      .from(inventoryTransactions)
      .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
      .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.itemId, ids), ne(locations.type, "quarantine")))
      .groupBy(inventoryTransactions.itemId),
    db
      .select({ itemId: workOrderMaterials.itemId, woId: workOrders.id, number: workOrders.number, required: workOrderMaterials.qtyRequired, issued: workOrderMaterials.qtyIssued })
      .from(workOrderMaterials)
      .innerJoin(workOrders, eq(workOrders.id, workOrderMaterials.workOrderId))
      .where(and(eq(workOrderMaterials.orgId, orgId), inArray(workOrderMaterials.itemId, ids), inArray(workOrders.status, ["planned", "released", "in_progress"])))
      .orderBy(asc(workOrders.number)),
  ]);
  return parts.map((p) => {
    const onHand = round4(Math.max(0, shelf.find((s) => s.itemId === p.id)?.qty ?? 0));
    const jobs = needs
      .filter((n) => n.itemId === p.id)
      .map((n) => ({ id: n.woId, number: n.number, need: round4(Number(n.required) - Number(n.issued)) }))
      .filter((j) => j.need > 1e-9);
    const needed = round4(jobs.reduce((s, j) => s + j.need, 0));
    return { itemId: p.id, sku: p.sku, name: p.name, uom: p.uom, customerId: p.customerId as string, customer: p.customer, onHand, needed, short: round4(Math.max(0, needed - onHand)), jobs };
  });
}
