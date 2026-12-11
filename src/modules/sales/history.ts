import { and, asc, desc, eq, inArray, notInArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, salesOrderLines, salesOrders, workOrderOperations, workOrders } from "@/lib/db/schema";
import { round4 } from "@/lib/money";

/** The last time a part was sold: the order, the quantity and the price after the line's discount. */
export type SaleSeen = { orderId: string; number: string; date: string; qty: number; unitPrice: number; customerId: string; customer: string };

/** The last job that made a part: the hours its steps were planned at against the hours clocked. */
export type JobSeen = { workOrderId: string; number: string; qty: number; date: string | null; estHours: number; actualHours: number; steps: { name: string; est: number; actual: number }[] };

/** What a repeat part was sold for and how its last job ran, for quoting it again. */
export type PartHistory = { lastSale: SaleSeen | null; byCustomer: Record<string, SaleSeen>; lastJob: JobSeen | null };

/**
 * Each part's history in three queries: its last sale to each customer (orders
 * that went ahead, newest first), and its last finished job with each step's
 * planned hours (setup and run) against the hours clocked on it.
 */
export async function partHistories(db: DbOrTx, orgId: string, itemIds?: string[]): Promise<Record<string, PartHistory>> {
  if (itemIds && !itemIds.length) return {};
  const sales = await db
    .selectDistinctOn([salesOrderLines.itemId, salesOrders.customerId], {
      itemId: salesOrderLines.itemId,
      orderId: salesOrders.id,
      number: salesOrders.number,
      date: salesOrders.orderDate,
      qty: salesOrderLines.qty,
      unitPrice: salesOrderLines.unitPrice,
      discountPct: salesOrderLines.discountPct,
      customerId: salesOrders.customerId,
      customer: customers.name,
    })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrderLines.orgId, orgId), notInArray(salesOrders.status, ["draft", "cancelled"]), itemIds ? inArray(salesOrderLines.itemId, itemIds) : undefined))
    .orderBy(salesOrderLines.itemId, salesOrders.customerId, desc(salesOrders.orderDate), desc(salesOrders.createdAt));
  const jobs = await db
    .selectDistinctOn([workOrders.itemId], { id: workOrders.id, number: workOrders.number, itemId: workOrders.itemId, qty: workOrders.qty, made: workOrders.qtyComplete, completedAt: workOrders.completedAt })
    .from(workOrders)
    .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.status, ["complete", "closed"]), itemIds ? inArray(workOrders.itemId, itemIds) : undefined))
    .orderBy(workOrders.itemId, desc(workOrders.completedAt), desc(workOrders.createdAt));
  const ops = jobs.length
    ? await db
        .select({ workOrderId: workOrderOperations.workOrderId, name: workOrderOperations.name, setup: workOrderOperations.plannedSetupHours, run: workOrderOperations.plannedRunHours, actual: workOrderOperations.actualHours })
        .from(workOrderOperations)
        .where(inArray(workOrderOperations.workOrderId, jobs.map((j) => j.id)))
        .orderBy(asc(workOrderOperations.seq))
    : [];
  const out: Record<string, PartHistory> = {};
  const slot = (itemId: string) => (out[itemId] ??= { lastSale: null, byCustomer: {}, lastJob: null });
  for (const s of sales) {
    const seen: SaleSeen = { orderId: s.orderId, number: s.number, date: s.date, qty: Number(s.qty), unitPrice: round4(Number(s.unitPrice) * (1 - Number(s.discountPct) / 100)), customerId: s.customerId, customer: s.customer };
    const h = slot(s.itemId);
    h.byCustomer[s.customerId] = seen;
    if (!h.lastSale || seen.date > h.lastSale.date || (seen.date === h.lastSale.date && seen.number > h.lastSale.number)) h.lastSale = seen;
  }
  for (const j of jobs) {
    const steps = ops.filter((o) => o.workOrderId === j.id).map((o) => ({ name: o.name, est: round4(Number(o.setup) + Number(o.run)), actual: round4(Number(o.actual)) }));
    slot(j.itemId).lastJob = {
      workOrderId: j.id,
      number: j.number,
      qty: Number(j.made) || Number(j.qty),
      date: j.completedAt ? j.completedAt.toISOString().slice(0, 10) : null,
      estHours: round4(steps.reduce((n, s) => n + s.est, 0)),
      actualHours: round4(steps.reduce((n, s) => n + s.actual, 0)),
      steps,
    };
  }
  return out;
}

/** "+12%" or "−8%": how far the hours clocked ran from the estimate. */
export function hoursVariance(j: Pick<JobSeen, "estHours" | "actualHours">): string | null {
  if (!j.estHours) return null;
  const pct = Math.round(((j.actualHours - j.estHours) / j.estHours) * 100);
  return pct === 0 ? "on the estimate" : `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`;
}
