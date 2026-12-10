import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  attachments,
  employees,
  items,
  laborEntries,
  locations,
  purchaseOrders,
  routingOperations,
  salesOrderLines,
  salesOrders,
  workCenters,
  workOrderMaterials,
  workOrderOperations,
  workOrders,
} from "@/lib/db/schema";
import { nextNumber } from "@/lib/numbering";
import { audit } from "@/lib/audit";
import { fmtQty, round4 } from "@/lib/money";
import { NeedsConfirmation } from "@/lib/errors";
import { activeBom, activeRouting, explodeForWorkOrder } from "@/modules/items/service";
import { moveStock, onHand } from "@/modules/inventory/service";
import { postEvent } from "@/modules/books/service";
import { recomputeOrderStatus } from "@/modules/sales/service";

export class ProductionError extends Error {}
type Actor = { orgId: string; userId: string };

export type Shortfall = { sku: string; location: string; onHand: number; need: number };

/** Taking these quantities would leave the shelf below zero; the user may go ahead once asked. */
export class ShortStockError extends NeedsConfirmation {
  constructor(public shortfalls: Shortfall[]) {
    super(
      `This takes stock below zero: ${shortfalls.map((s) => `${s.sku} at ${s.location} (${fmtQty(s.onHand)} on the shelf, ${fmtQty(s.need)} used)`).join("; ")}. Post it anyway and count the shelf later?`,
      "Post anyway",
    );
  }
}

const today = () => new Date().toISOString().slice(0, 10);

/** Plan a work order: copy the active BOM (exploded) and routing onto it. */
export async function createWorkOrder(
  db: DbOrTx,
  actor: Actor,
  input: { itemId: string; qty: number; dueDate?: string | null; salesOrderLineId?: string | null; priority?: number; notes?: string | null },
) {
  const [item] = await db.select().from(items).where(and(eq(items.id, input.itemId), eq(items.orgId, actor.orgId)));
  if (!item) throw new ProductionError("Item not found");
  if (item.type !== "make") throw new ProductionError(`${item.sku} is a ${item.type} item; only make items get work orders`);
  const qty = Number(input.qty);
  if (qty <= 0) throw new ProductionError("Quantity must be positive");
  const bom = await activeBom(db, actor.orgId, item.id);
  const routing = await activeRouting(db, actor.orgId, item.id);
  const number = await nextNumber(db, actor.orgId, "wo");
  const [wo] = await db
    .insert(workOrders)
    .values({
      orgId: actor.orgId,
      number,
      itemId: item.id,
      qty,
      dueDate: input.dueDate ?? null,
      salesOrderLineId: input.salesOrderLineId ?? null,
      bomRevisionId: bom?.id ?? null,
      routingId: routing?.id ?? null,
      priority: input.priority ?? 5,
      notes: input.notes ?? null,
    })
    .returning();
  const exploded = await explodeForWorkOrder(db, actor.orgId, item.id, qty);
  if (exploded.length) {
    await db.insert(workOrderMaterials).values(
      exploded.map((l) => ({ orgId: actor.orgId, workOrderId: wo.id, itemId: l.itemId, qtyRequired: l.qty, opSeq: l.opSeq })),
    );
  }
  if (routing) {
    const ops = await db.select().from(routingOperations).where(eq(routingOperations.routingId, routing.id)).orderBy(asc(routingOperations.seq));
    if (ops.length) {
      await db.insert(workOrderOperations).values(
        ops.map((op) => ({
          orgId: actor.orgId,
          workOrderId: wo.id,
          seq: op.seq,
          name: op.name,
          workCenterId: op.workCenterId,
          plannedSetupHours: Number(op.setupHours),
          plannedRunHours: round4(Number(op.runHoursPerUnit) * qty),
          outsideVendorId: op.outsideVendorId,
          outsideCostPerUnit: Number(op.outsideCostPerUnit),
          instructions: op.instructions,
          backflush: op.backflush,
        })),
      );
    }
  }
  await audit(db, { ...actor, action: "wo.create", entityType: "wo", entityId: wo.id });
  return wo;
}

/** One work order per open make-item line on a confirmed order. */
export async function createWorkOrdersForOrder(db: DbOrTx, actor: Actor, orderId: string) {
  const [order] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!order) throw new ProductionError("Order not found");
  const lines = await db
    .select({ line: salesOrderLines, itemType: items.type })
    .from(salesOrderLines)
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(eq(salesOrderLines.orderId, orderId));
  const existing = await db
    .select({ lineId: workOrders.salesOrderLineId })
    .from(workOrders)
    .where(and(eq(workOrders.orgId, actor.orgId), inArray(workOrders.salesOrderLineId, lines.map((l) => l.line.id))));
  const created = [];
  for (const { line, itemType } of lines) {
    if (itemType !== "make") continue;
    if (existing.some((e) => e.lineId === line.id)) continue;
    created.push(
      await createWorkOrder(db, actor, {
        itemId: line.itemId,
        qty: Number(line.qty) - Number(line.qtyShipped),
        dueDate: line.promisedDate ?? order.promisedDate,
        salesOrderLineId: line.id,
      }),
    );
  }
  if (created.length && order.status === "confirmed") {
    await db.update(salesOrders).set({ status: "in_production", updatedAt: new Date() }).where(eq(salesOrders.id, orderId));
  }
  return created;
}

export async function releaseWorkOrder(db: DbOrTx, actor: Actor, workOrderId: string) {
  const wo = await getWo(db, actor.orgId, workOrderId);
  if (wo.status !== "planned") throw new ProductionError("Only planned work orders can be released");
  await db.update(workOrders).set({ status: "released", startDate: wo.startDate ?? today(), updatedAt: new Date() }).where(eq(workOrders.id, wo.id));
  await audit(db, { ...actor, action: "wo.release", entityType: "wo", entityId: wo.id });
}

async function getWo(db: DbOrTx, orgId: string, id: string) {
  const [wo] = await db.select().from(workOrders).where(and(eq(workOrders.id, id), eq(workOrders.orgId, orgId)));
  if (!wo) throw new ProductionError("Work order not found");
  return wo;
}

async function markInProgress(db: DbOrTx, wo: typeof workOrders.$inferSelect) {
  if (wo.status === "released") {
    await db.update(workOrders).set({ status: "in_progress", updatedAt: new Date() }).where(eq(workOrders.id, wo.id));
  }
}

/** Issue material from stock into WIP. Posts WIP / Inventory at average cost. */
export async function issueMaterial(
  db: DbOrTx,
  actor: Actor,
  input: { workOrderId: string; itemId: string; qty: number; locationId: string; lotNumber?: string | null; allowNegative?: boolean; memo?: string },
) {
  const wo = await getWo(db, actor.orgId, input.workOrderId);
  if (!["released", "in_progress"].includes(wo.status)) throw new ProductionError("Release the work order before issuing material");
  const qty = Number(input.qty);
  if (qty <= 0) throw new ProductionError("Quantity must be positive");
  if (!input.allowNegative) {
    const here = await onHand(db, actor.orgId, input.itemId, input.locationId);
    if (here + 1e-9 < qty) throw new ShortStockError([await shortfall(db, input.itemId, input.locationId, here, qty)]);
  }
  const { value } = await moveStock(db, {
    orgId: actor.orgId,
    userId: actor.userId,
    itemId: input.itemId,
    locationId: input.locationId,
    qty: -qty,
    type: "issue",
    lotNumber: input.lotNumber ?? null,
    refType: "wo",
    refId: wo.id,
    memo: input.memo ?? `Issued to ${wo.number}`,
    glEvent: "production.issue",
    allowNegative: input.allowNegative,
  });
  const [mat] = await db
    .select()
    .from(workOrderMaterials)
    .where(and(eq(workOrderMaterials.workOrderId, wo.id), eq(workOrderMaterials.itemId, input.itemId)));
  if (mat) {
    await db.update(workOrderMaterials).set({ qtyIssued: round4(Number(mat.qtyIssued) + qty), updatedAt: new Date() }).where(eq(workOrderMaterials.id, mat.id));
  } else {
    await db.insert(workOrderMaterials).values({ orgId: actor.orgId, workOrderId: wo.id, itemId: input.itemId, qtyRequired: 0, qtyIssued: qty });
  }
  await db.update(workOrders).set({ materialCost: sql`${workOrders.materialCost} + ${value}`, updatedAt: new Date() }).where(eq(workOrders.id, wo.id));
  await markInProgress(db, wo);
  return value;
}

/** Issue every remaining requirement from one location; returns what could not be issued. */
/** The materials a job's backflush steps issue when they report: nobody issues those by hand. */
export async function backflushedMaterials(db: DbOrTx, workOrderId: string): Promise<Set<string>> {
  const ops = await db.select({ seq: workOrderOperations.seq, backflush: workOrderOperations.backflush }).from(workOrderOperations).where(eq(workOrderOperations.workOrderId, workOrderId)).orderBy(asc(workOrderOperations.seq));
  const flagged = new Set(ops.filter((o) => o.backflush).map((o) => o.seq));
  if (!flagged.size) return new Set();
  const lastSeq = ops[ops.length - 1].seq;
  const mats = await db.select({ id: workOrderMaterials.id, opSeq: workOrderMaterials.opSeq }).from(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, workOrderId));
  return new Set(mats.filter((m) => flagged.has(m.opSeq ?? lastSeq)).map((m) => m.id));
}

/** Issue everything a job still needs from one place, except what its backflush steps will issue. Returns what was short. */
export async function issueAllMaterials(db: DbOrTx, actor: Actor, workOrderId: string, locationId: string) {
  const mats = await db
    .select({ m: workOrderMaterials, sku: items.sku })
    .from(workOrderMaterials)
    .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
    .where(eq(workOrderMaterials.workOrderId, workOrderId));
  const automatic = await backflushedMaterials(db, workOrderId);
  const short: { sku: string; needed: number; available: number }[] = [];
  for (const { m, sku } of mats) {
    if (automatic.has(m.id)) continue;
    const remaining = round4(Number(m.qtyRequired) - Number(m.qtyIssued));
    if (remaining <= 0) continue;
    const available = await onHand(db, actor.orgId, m.itemId, locationId);
    if (available + 1e-9 < remaining) {
      short.push({ sku, needed: remaining, available });
      continue;
    }
    await issueMaterial(db, actor, { workOrderId, itemId: m.itemId, qty: remaining, locationId });
  }
  return short;
}

async function shortfall(db: DbOrTx, itemId: string, locationId: string, onHandQty: number, need: number): Promise<Shortfall> {
  const [it] = await db.select({ sku: items.sku }).from(items).where(eq(items.id, itemId));
  const [loc] = await db.select({ code: locations.code }).from(locations).where(eq(locations.id, locationId));
  return { sku: it?.sku ?? "?", location: loc?.code ?? "?", onHand: onHandQty, need: round4(need) };
}

/** Where a part is taken from when nobody picks: its default location, else the first stock location. */
async function issueLocation(db: DbOrTx, orgId: string, itemId: string, fallback?: string | null): Promise<string> {
  const [it] = await db.select({ loc: items.defaultLocationId }).from(items).where(eq(items.id, itemId));
  if (it?.loc) return it.loc;
  if (fallback) return fallback;
  const [loc] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.type, "stock"), eq(locations.active, true)))
    .orderBy(asc(locations.code))
    .limit(1);
  if (!loc) throw new ProductionError("No stock location to take materials from");
  return loc.id;
}

/**
 * Backflush: issue the materials a step has used, so nobody issues them by
 * hand. A step marked backflush uses the parts tied to it on the BOM (parts
 * tied to no step belong to the last step) for the units it has reported so
 * far, good and scrap. At completion every backflush step is topped up to the
 * units finished. Nothing is issued twice: anything already issued, by hand
 * or by an earlier report, counts. Short stock asks first unless allowNegative.
 */
export async function backflush(
  db: DbOrTx,
  actor: Actor,
  workOrderId: string,
  input: { opSeq?: number | null; units: number; final?: boolean; allowNegative?: boolean; locationId?: string | null },
): Promise<{ issued: { itemId: string; qty: number }[]; value: number }> {
  const wo = await getWo(db, actor.orgId, workOrderId);
  const ops = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id)).orderBy(asc(workOrderOperations.seq));
  const flagged = ops.filter((o) => o.backflush);
  if (!flagged.length || !(input.units > 0)) return { issued: [], value: 0 };
  const lastSeq = ops.length ? ops[ops.length - 1].seq : null;
  const steps = input.final ? flagged.map((o) => o.seq) : flagged.filter((o) => o.seq === input.opSeq).map((o) => o.seq);
  if (!steps.length) return { issued: [], value: 0 };
  const mats = await db.select().from(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, wo.id));
  const perUnit = (m: typeof workOrderMaterials.$inferSelect) => (Number(wo.qty) > 0 ? Number(m.qtyRequired) / Number(wo.qty) : 0);
  const plan: { itemId: string; qty: number; locationId: string }[] = [];
  for (const m of mats) {
    const step = m.opSeq ?? lastSeq;
    if (step === null || !steps.includes(step)) continue;
    const remaining = round4(Number(m.qtyRequired) - Number(m.qtyIssued));
    // What the units so far have used, less what is already issued (by hand or earlier reports).
    const want = round4(perUnit(m) * input.units - Number(m.qtyIssued));
    const qty = round4(Math.min(Math.max(0, remaining), Math.max(0, want)));
    if (qty <= 0) continue;
    plan.push({ itemId: m.itemId, qty, locationId: await issueLocation(db, actor.orgId, m.itemId, input.locationId) });
  }
  if (!input.allowNegative) {
    const short: Shortfall[] = [];
    for (const p of plan) {
      const here = await onHand(db, actor.orgId, p.itemId, p.locationId);
      if (here + 1e-9 < p.qty) short.push(await shortfall(db, p.itemId, p.locationId, here, p.qty));
    }
    if (short.length) throw new ShortStockError(short);
  }
  let value = 0;
  for (const p of plan) {
    value += await issueMaterial(db, actor, { workOrderId: wo.id, itemId: p.itemId, qty: p.qty, locationId: p.locationId, allowNegative: true, memo: `Backflushed to ${wo.number}` });
  }
  return { issued: plan.map((p) => ({ itemId: p.itemId, qty: p.qty })), value: round4(value) };
}

/**
 * The rate a job's hours are costed at: the step's work center rate, the same
 * rate the estimate used, so a job's labour moves only with its hours. A step
 * with no work center, or one with no rate, falls back to the person's rate.
 */
async function laborRate(db: DbOrTx, op: { workCenterId: string | null }, emp: { hourlyRate: number | string }): Promise<number> {
  if (op.workCenterId) {
    const [wc] = await db.select({ rate: workCenters.hourlyRate }).from(workCenters).where(eq(workCenters.id, op.workCenterId));
    if (Number(wc?.rate) > 0) return Number(wc.rate);
  }
  return Number(emp.hourlyRate);
}

export async function clockIn(db: DbOrTx, actor: Actor, input: { operationId: string; employeeId: string }) {
  const [op] = await db.select().from(workOrderOperations).where(and(eq(workOrderOperations.id, input.operationId), eq(workOrderOperations.orgId, actor.orgId)));
  if (!op) throw new ProductionError("Operation not found");
  const wo = await getWo(db, actor.orgId, op.workOrderId);
  if (!["released", "in_progress"].includes(wo.status)) throw new ProductionError(`${wo.number} is ${wo.status}`);
  const [emp] = await db.select().from(employees).where(and(eq(employees.id, input.employeeId), eq(employees.orgId, actor.orgId)));
  if (!emp) throw new ProductionError("Employee not found");
  const open = await db
    .select({ id: laborEntries.id })
    .from(laborEntries)
    .where(and(eq(laborEntries.employeeId, emp.id), sql`${laborEntries.endedAt} is null`));
  if (open.length) throw new ProductionError(`${emp.name} is already clocked in; clock out first`);
  const [entry] = await db
    .insert(laborEntries)
    .values({ orgId: actor.orgId, workOrderOperationId: op.id, employeeId: emp.id, hourlyRate: await laborRate(db, op, emp) })
    .returning();
  await db.update(workOrderOperations).set({ status: "in_progress", updatedAt: new Date() }).where(eq(workOrderOperations.id, op.id));
  await markInProgress(db, wo);
  return entry;
}

/** Clock out: hours * rate posts WIP / Labour absorbed and lands on the job. */
export async function clockOut(
  db: DbOrTx,
  actor: Actor,
  input: { laborEntryId: string; qtyGood?: number; qtyScrap?: number; scrapReason?: string | null; notes?: string | null; endedAt?: Date; operationComplete?: boolean; allowNegative?: boolean },
) {
  const [entry] = await db.select().from(laborEntries).where(and(eq(laborEntries.id, input.laborEntryId), eq(laborEntries.orgId, actor.orgId)));
  if (!entry) throw new ProductionError("Labour entry not found");
  if (entry.endedAt) throw new ProductionError("Already clocked out");
  const endedAt = input.endedAt ?? new Date();
  const hours = round4(Math.max(0, (endedAt.getTime() - entry.startedAt.getTime()) / 3_600_000));
  const result = await finishLabor(db, actor, entry, { hours, endedAt, qtyGood: input.qtyGood ?? 0, qtyScrap: input.qtyScrap ?? 0, notes: input.notes, operationComplete: input.operationComplete, allowNegative: input.allowNegative });
  if (input.scrapReason && (input.qtyScrap ?? 0) > 0) await db.update(laborEntries).set({ scrapReason: input.scrapReason }).where(eq(laborEntries.id, entry.id));
  return result;
}

/** Manual time entry (paper timesheet, supervisor correction). */
export async function recordLabor(
  db: DbOrTx,
  actor: Actor,
  input: { operationId: string; employeeId: string; hours: number; qtyGood?: number; qtyScrap?: number; notes?: string | null; operationComplete?: boolean; allowNegative?: boolean },
) {
  const [op] = await db.select().from(workOrderOperations).where(and(eq(workOrderOperations.id, input.operationId), eq(workOrderOperations.orgId, actor.orgId)));
  if (!op) throw new ProductionError("Operation not found");
  const wo = await getWo(db, actor.orgId, op.workOrderId);
  if (!["released", "in_progress"].includes(wo.status)) throw new ProductionError(`${wo.number} is ${wo.status}`);
  const [emp] = await db.select().from(employees).where(and(eq(employees.id, input.employeeId), eq(employees.orgId, actor.orgId)));
  if (!emp) throw new ProductionError("Employee not found");
  const hours = round4(Number(input.hours));
  if (hours <= 0) throw new ProductionError("Hours must be positive");
  const now = new Date();
  const [entry] = await db
    .insert(laborEntries)
    .values({
      orgId: actor.orgId,
      workOrderOperationId: op.id,
      employeeId: emp.id,
      hourlyRate: await laborRate(db, op, emp),
      startedAt: new Date(now.getTime() - hours * 3_600_000),
    })
    .returning();
  await markInProgress(db, wo);
  return finishLabor(db, actor, entry, { hours, endedAt: now, qtyGood: input.qtyGood ?? 0, qtyScrap: input.qtyScrap ?? 0, notes: input.notes, operationComplete: input.operationComplete, allowNegative: input.allowNegative });
}

async function finishLabor(
  db: DbOrTx,
  actor: Actor,
  entry: typeof laborEntries.$inferSelect,
  input: { hours: number; endedAt: Date; qtyGood: number; qtyScrap: number; notes?: string | null; operationComplete?: boolean; allowNegative?: boolean },
) {
  const cost = round4(input.hours * Number(entry.hourlyRate));
  await db
    .update(laborEntries)
    .set({ endedAt: input.endedAt, hours: input.hours, qtyGood: input.qtyGood, qtyScrap: input.qtyScrap, notes: input.notes ?? null, updatedAt: new Date() })
    .where(eq(laborEntries.id, entry.id));
  const [op] = await db.select().from(workOrderOperations).where(eq(workOrderOperations.id, entry.workOrderOperationId));
  const wo = await getWo(db, actor.orgId, op.workOrderId);
  await db
    .update(workOrderOperations)
    .set({
      actualHours: round4(Number(op.actualHours) + input.hours),
      qtyComplete: round4(Number(op.qtyComplete) + input.qtyGood),
      qtyScrap: round4(Number(op.qtyScrap) + input.qtyScrap),
      status: input.operationComplete || Number(op.qtyComplete) + input.qtyGood >= Number(wo.qty) - 1e-9 ? "complete" : "in_progress",
      updatedAt: new Date(),
    })
    .where(eq(workOrderOperations.id, op.id));
  if (cost > 0) {
    await postEvent(db, { orgId: actor.orgId, event: "production.labor", amount: cost, date: today(), memo: `${wo.number} ${op.name} ${input.hours}h`, sourceType: "labor", sourceId: entry.id });
    await db.update(workOrders).set({ laborCost: sql`${workOrders.laborCost} + ${cost}`, updatedAt: new Date() }).where(eq(workOrders.id, wo.id));
  }
  const reported = round4(input.qtyGood + input.qtyScrap);
  const units = round4(Number(op.qtyComplete) + Number(op.qtyScrap) + reported);
  const used = op.backflush && reported > 0 ? await backflush(db, actor, wo.id, { opSeq: op.seq, units, allowNegative: input.allowNegative }) : { issued: [], value: 0 };
  return { hours: input.hours, cost, backflushed: used.issued.length, backflushValue: used.value };
}

/**
 * Complete a work order: apply overhead, write off scrap, and move the good
 * units into stock at their actual cost (WIP is relieved to zero).
 */
export async function completeWorkOrder(
  db: DbOrTx,
  actor: Actor,
  input: { workOrderId: string; qtyGood: number; qtyScrap?: number; scrapReason?: string | null; locationId: string; lotNumber?: string | null; overheadPct?: number; allowNegative?: boolean },
) {
  const before = await getWo(db, actor.orgId, input.workOrderId);
  if (!["released", "in_progress"].includes(before.status)) throw new ProductionError(`${before.number} is ${before.status}`);
  const good = round4(Number(input.qtyGood));
  const scrap = round4(Number(input.qtyScrap ?? 0));
  if (good <= 0 && scrap <= 0) throw new ProductionError("Report a good or scrapped quantity");
  const [loc] = await db.select().from(locations).where(and(eq(locations.id, input.locationId), eq(locations.orgId, actor.orgId)));
  if (!loc) throw new ProductionError("Location not found");
  // Backflush steps are topped up to what was finished, so the job's cost includes them.
  await backflush(db, actor, before.id, { units: round4(Number(before.qtyComplete) + Number(before.qtyScrap) + good + scrap), final: true, allowNegative: input.allowNegative });
  const wo = await getWo(db, actor.orgId, input.workOrderId);

  const overhead = round4((Number(wo.laborCost) * Number(input.overheadPct ?? 0)) / 100 - Number(wo.overheadCost));
  if (overhead > 0) {
    await postEvent(db, { orgId: actor.orgId, event: "production.overhead", amount: overhead, date: today(), memo: `${wo.number} overhead`, sourceType: "wo", sourceId: wo.id });
  }
  const totalCost = round4(Number(wo.materialCost) + Number(wo.laborCost) + Number(wo.outsideCost) + Number(wo.overheadCost) + Math.max(0, overhead));
  const units = good + scrap;
  const costPerUnit = units > 0 ? round4(totalCost / units) : 0;
  const scrapValue = round4(costPerUnit * scrap);
  let goodValue = round4(totalCost - scrapValue);
  if (good <= 0) goodValue = 0;
  if (scrapValue > 0) {
    await postEvent(db, { orgId: actor.orgId, event: "production.scrap", amount: scrapValue, date: today(), memo: `${wo.number} scrap ${scrap}`, sourceType: "wo", sourceId: wo.id });
  }
  if (good > 0) {
    await moveStock(db, {
      orgId: actor.orgId,
      userId: actor.userId,
      itemId: wo.itemId,
      locationId: loc.id,
      qty: good,
      unitCost: round4(goodValue / good),
      type: "complete",
      lotNumber: input.lotNumber ?? wo.number,
      refType: "wo",
      refId: wo.id,
      memo: `${wo.number} complete`,
      glEvent: "production.complete",
    });
  }
  await db
    .update(workOrders)
    .set({
      status: "complete",
      qtyComplete: round4(Number(wo.qtyComplete) + good),
      qtyScrap: round4(Number(wo.qtyScrap) + scrap),
      overheadCost: round4(Number(wo.overheadCost) + Math.max(0, overhead)),
      scrapReason: scrap > 0 ? (input.scrapReason ?? wo.scrapReason) : wo.scrapReason,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(workOrders.id, wo.id));
  await db.update(workOrderOperations).set({ status: "complete" }).where(eq(workOrderOperations.workOrderId, wo.id));
  if (wo.salesOrderLineId) {
    const [line] = await db.select().from(salesOrderLines).where(eq(salesOrderLines.id, wo.salesOrderLineId));
    if (line) await recomputeOrderStatus(db, actor.orgId, line.orderId);
  }
  await audit(db, { ...actor, action: "wo.complete", entityType: "wo", entityId: wo.id, data: { good, scrap, totalCost } });
  return { good, scrap, totalCost, unitCost: good > 0 ? round4(goodValue / good) : 0 };
}

export async function cancelWorkOrder(db: DbOrTx, actor: Actor, workOrderId: string) {
  const wo = await getWo(db, actor.orgId, workOrderId);
  if (Number(wo.materialCost) + Number(wo.laborCost) > 0) throw new ProductionError("Work orders with cost on them must be completed, not cancelled");
  await db.update(workOrders).set({ status: "cancelled", updatedAt: new Date() }).where(eq(workOrders.id, wo.id));
}

/**
 * Remove a work order nothing has happened on: no material issued, no labor,
 * no completions, no outside-processing PO. Once work starts it is completed
 * or cancelled instead.
 */
export async function deleteWorkOrder(db: DbOrTx, actor: Actor, workOrderId: string) {
  const wo = await getWo(db, actor.orgId, workOrderId);
  if (!["planned", "released", "cancelled"].includes(wo.status)) {
    throw new ProductionError(`${wo.number} is ${wo.status.replaceAll("_", " ")}. Complete or cancel it instead of deleting`);
  }
  const cost = Number(wo.materialCost) + Number(wo.laborCost) + Number(wo.outsideCost) + Number(wo.overheadCost);
  if (cost > 0 || Number(wo.qtyComplete) > 0 || Number(wo.qtyScrap) > 0) {
    throw new ProductionError(`${wo.number} has cost or completions on it and cannot be deleted`);
  }
  const ops = (await db.select({ id: workOrderOperations.id }).from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id))).map((o) => o.id);
  if (ops.length) {
    const [lc] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(laborEntries).where(inArray(laborEntries.workOrderOperationId, ops));
    if (lc?.n) throw new ProductionError(`${wo.number} has labor on it and cannot be deleted`);
  }
  const [pc] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.orgId, actor.orgId), eq(purchaseOrders.workOrderId, wo.id)));
  if (pc?.n) throw new ProductionError(`${wo.number} has an outside-processing PO and cannot be deleted`);
  await db.delete(attachments).where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, "work-order"), eq(attachments.entityId, wo.id)));
  await db.delete(workOrders).where(eq(workOrders.id, wo.id));
  await audit(db, { ...actor, action: "wo.delete", entityType: "wo", entityId: wo.id, data: { number: wo.number, itemId: wo.itemId, status: wo.status } });
  if (wo.salesOrderLineId) {
    // An order with no live work orders left goes back to confirmed.
    const [line] = await db.select({ orderId: salesOrderLines.orderId }).from(salesOrderLines).where(eq(salesOrderLines.id, wo.salesOrderLineId));
    if (line) {
      const remaining = await db
        .select({ id: workOrders.id })
        .from(workOrders)
        .innerJoin(salesOrderLines, eq(salesOrderLines.id, workOrders.salesOrderLineId))
        .where(and(eq(salesOrderLines.orderId, line.orderId), ne(workOrders.status, "cancelled")));
      if (!remaining.length) {
        await db
          .update(salesOrders)
          .set({ status: "confirmed", updatedAt: new Date() })
          .where(and(eq(salesOrders.id, line.orderId), eq(salesOrders.status, "in_production")));
      }
    }
  }
  return wo;
}

/** The schedule board: open operations per work centre with load vs capacity. */
export async function scheduleBoard(db: DbOrTx, orgId: string) {
  const centers = await db.select().from(workCenters).where(and(eq(workCenters.orgId, orgId), eq(workCenters.active, true))).orderBy(asc(workCenters.code));
  const ops = await db
    .select({
      op: workOrderOperations,
      woNumber: workOrders.number,
      woId: workOrders.id,
      woStatus: workOrders.status,
      dueDate: workOrders.dueDate,
      priority: workOrders.priority,
      woQty: workOrders.qty,
      sku: items.sku,
      itemName: items.name,
    })
    .from(workOrderOperations)
    .innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId))
    .innerJoin(items, eq(items.id, workOrders.itemId))
    .where(and(eq(workOrderOperations.orgId, orgId), inArray(workOrders.status, ["released", "in_progress"]), inArray(workOrderOperations.status, ["pending", "in_progress"])))
    .orderBy(asc(workOrders.priority), asc(workOrders.dueDate), asc(workOrderOperations.seq));
  return centers.map((wc) => {
    const mine = ops.filter((o) => o.op.workCenterId === wc.id);
    const loadHours = round4(mine.reduce((s, o) => s + Math.max(0, Number(o.op.plannedSetupHours) + Number(o.op.plannedRunHours) - Number(o.op.actualHours)), 0));
    const daysOfWork = Number(wc.capacityHoursPerDay) > 0 ? round4(loadHours / Number(wc.capacityHoursPerDay)) : 0;
    return { workCenter: wc, operations: mine, loadHours, daysOfWork };
  });
}

export async function listWorkOrders(db: DbOrTx, orgId: string, statuses?: string[], q?: string) {
  const conds = [eq(workOrders.orgId, orgId)];
  if (statuses?.length) conds.push(inArray(workOrders.status, statuses as (typeof workOrders.status.enumValues)[number][]));
  if (q) conds.push(or(ilike(workOrders.number, `%${q}%`), ilike(items.sku, `%${q}%`), ilike(items.name, `%${q}%`))!);
  return db
    .select({
      id: workOrders.id,
      number: workOrders.number,
      status: workOrders.status,
      qty: workOrders.qty,
      qtyComplete: workOrders.qtyComplete,
      dueDate: workOrders.dueDate,
      priority: workOrders.priority,
      sku: items.sku,
      itemName: items.name,
      materialCost: workOrders.materialCost,
      laborCost: workOrders.laborCost,
      outsideCost: workOrders.outsideCost,
      overheadCost: workOrders.overheadCost,
      salesOrderLineId: workOrders.salesOrderLineId,
    })
    .from(workOrders)
    .innerJoin(items, eq(items.id, workOrders.itemId))
    .where(and(...conds))
    .orderBy(asc(workOrders.priority), asc(workOrders.dueDate), desc(workOrders.number));
}

/** Planning fields on a work order: priority, dates, notes, and quantity while still planned. */
export async function updateWorkOrder(
  db: DbOrTx,
  actor: Actor,
  workOrderId: string,
  patch: { priority?: number | null; dueDate?: string | null; scheduledStart?: string | null; scheduledEnd?: string | null; notes?: string | null; qty?: number | null },
) {
  const wo = await getWo(db, actor.orgId, workOrderId);
  if (["complete", "closed", "cancelled"].includes(wo.status)) throw new ProductionError(`${wo.number} is ${wo.status}`);
  if (patch.qty != null && Number(patch.qty) !== Number(wo.qty)) {
    if (wo.status !== "planned") throw new ProductionError("Quantity can only change while the work order is planned");
    const ratio = Number(patch.qty) / Number(wo.qty);
    const mats = await db.select().from(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, wo.id));
    for (const m of mats) await db.update(workOrderMaterials).set({ qtyRequired: round4(Number(m.qtyRequired) * ratio) }).where(eq(workOrderMaterials.id, m.id));
    const ops = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id));
    for (const o of ops) await db.update(workOrderOperations).set({ plannedRunHours: round4(Number(o.plannedRunHours) * ratio) }).where(eq(workOrderOperations.id, o.id));
  }
  await db
    .update(workOrders)
    .set({
      priority: patch.priority ?? wo.priority,
      dueDate: patch.dueDate === undefined ? wo.dueDate : patch.dueDate,
      scheduledStart: patch.scheduledStart === undefined ? wo.scheduledStart : patch.scheduledStart,
      scheduledEnd: patch.scheduledEnd === undefined ? wo.scheduledEnd : patch.scheduledEnd,
      notes: patch.notes === undefined ? wo.notes : patch.notes,
      qty: patch.qty != null ? Number(patch.qty) : wo.qty,
      updatedAt: new Date(),
    })
    .where(eq(workOrders.id, wo.id));
  await audit(db, { ...actor, action: "wo.update", entityType: "wo", entityId: wo.id, data: patch });
}

/** Material availability for a work order: what is still needed and whether stock covers it. */
export async function materialAvailability(db: DbOrTx, orgId: string, workOrderId: string) {
  const mats = await db
    .select({ m: workOrderMaterials, sku: items.sku, name: items.name, type: items.type })
    .from(workOrderMaterials)
    .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
    .where(and(eq(workOrderMaterials.orgId, orgId), eq(workOrderMaterials.workOrderId, workOrderId)));
  const out = [];
  for (const r of mats) {
    const stock = await onHand(db, orgId, r.m.itemId);
    const remaining = round4(Number(r.m.qtyRequired) - Number(r.m.qtyIssued));
    out.push({ ...r, onHand: stock, remaining, short: round4(Math.max(0, remaining - stock)) });
  }
  return out;
}
