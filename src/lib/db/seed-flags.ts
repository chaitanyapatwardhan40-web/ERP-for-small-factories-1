/**
 * For checkpoint 8 in the sample companies: what the flags on Today look for.
 * A vendor whose last deliveries came late, with an order due next week, at
 * the factory and the wholesaler; a work order running over its hours; a
 * project using its hours faster than its tasks get done. (A customer paying more slowly, and
 * parts used faster than their reorder points allow for, are in the
 * wholesaler's data already.)
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { employees, items, locations, memberships, orgs, projectTasks, projects, purchaseOrderLines, purchaseOrders, receipts, vendorItems, workCenters, workOrderOperations, workOrders } from "./schema";
import { createBillFromPo, createPurchaseOrder, payBill, receivePurchaseOrder, setPoStatus } from "@/modules/purchasing/service";
import { recordLabor } from "@/modules/production/service";
import { toggleTask } from "@/modules/projects/service";
import { addDays, round2, today } from "@/lib/money";

async function actorOf(db: DbOrTx, orgName: string) {
  const [org] = await db.select().from(orgs).where(eq(orgs.name, orgName));
  if (!org) return null;
  const [owner] = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.orgId, org.id), eq(memberships.role, "owner"))).limit(1);
  return { orgId: org.id, userId: owner.userId };
}

/**
 * The vendor the company buys most from: its last four deliveries came three
 * to six days after the date expected (orders placed, received late, billed
 * and paid where there were not four already), and another order is due in
 * five days.
 */
async function lateVendor(db: DbOrTx, orgName: string) {
  const actor = await actorOf(db, orgName);
  if (!actor) return;
  const received = await db
    .select({ vendorId: purchaseOrders.vendorId, poId: purchaseOrders.id, first: sql<string>`min(${receipts.receivedAt})::date::text` })
    .from(receipts)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, receipts.poId))
    .where(eq(receipts.orgId, actor.orgId))
    .groupBy(purchaseOrders.vendorId, purchaseOrders.id);
  const offersOf = async (vendorId: string) =>
    db
      .select({ itemId: vendorItems.itemId, part: vendorItems.vendorPartNo, cost: vendorItems.lastCost, min: vendorItems.minQty })
      .from(vendorItems)
      .innerJoin(items, eq(items.id, vendorItems.itemId))
      .where(and(eq(vendorItems.orgId, actor.orgId), eq(vendorItems.vendorId, vendorId), eq(items.status, "active"), inArray(items.type, ["buy"]), sql`${vendorItems.lastCost} > 0`))
      .orderBy(asc(items.sku))
      .limit(2);
  // The vendor with the most deliveries among those with a price list to order from.
  const counts = new Map<string, number>();
  for (const r of received) counts.set(r.vendorId, (counts.get(r.vendorId) ?? 0) + 1);
  const listed = [...new Set((await db.select({ v: vendorItems.vendorId }).from(vendorItems).where(eq(vendorItems.orgId, actor.orgId))).map((r) => r.v))];
  listed.sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
  let vendorId: string | undefined;
  let offers: Awaited<ReturnType<typeof offersOf>> = [];
  for (const v of listed) {
    offers = await offersOf(v);
    if (offers.length) {
      vendorId = v;
      break;
    }
  }
  if (!vendorId) return;
  const late = [4, 6, 3, 5];
  const last = received.filter((r) => r.vendorId === vendorId).sort((a, b) => (a.first < b.first ? 1 : -1)).slice(0, 4);
  for (const [i, r] of last.entries()) await db.update(purchaseOrders).set({ expectedDate: addDays(r.first, -late[i]) }).where(eq(purchaseOrders.id, r.poId));
  const [place] = await db.select().from(locations).where(and(eq(locations.orgId, actor.orgId), eq(locations.active, true), eq(locations.type, "stock"))).orderBy(asc(locations.code)).limit(1);
  // Too few deliveries on file: earlier orders, each received late, billed and paid.
  for (let i = last.length; i < 4 && place; i++) {
    const ordered = addDays(today(), -(84 - i * 16));
    const expected = addDays(ordered, 7);
    const arrived = addDays(expected, late[i]);
    const po = await createPurchaseOrder(db, actor, { vendorId, orderDate: ordered, expectedDate: expected, lines: offers.map((o) => ({ itemId: o.itemId, vendorPartNo: o.part, qty: Math.max(Number(o.min) || 0, 12), unitCost: Number(o.cost) })) });
    await setPoStatus(db, actor, po.id, "sent");
    const poLines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
    await receivePurchaseOrder(db, actor, { poId: po.id, receivedAt: new Date(`${arrived}T15:00:00Z`), packingSlip: `PS-${po.number.slice(-4)}`, lines: poLines.map((l) => ({ poLineId: l.id, qty: Number(l.qty), locationId: place.id })) });
    const bill = await createBillFromPo(db, actor, { poId: po.id, billDate: addDays(arrived, 1), vendorRef: `INV-${po.number.slice(-4)}${i}` });
    if (addDays(arrived, 30) < today()) await payBill(db, actor, { billId: bill.id, amount: Number(bill.total), paidAt: addDays(arrived, 30), method: "ach" });
  }
  const po = await createPurchaseOrder(db, actor, {
    vendorId,
    orderDate: addDays(today(), -2),
    expectedDate: addDays(today(), 5),
    lines: offers.map((o) => ({ itemId: o.itemId, vendorPartNo: o.part, qty: Math.max(Number(o.min) || 0, 24), unitCost: Number(o.cost) })),
  });
  await setPoStatus(db, actor, po.id, "sent");
}

/** A work order whose current step took two and a half times its planned hours, finished now. */
async function jobOver(db: DbOrTx, orgName: string) {
  const actor = await actorOf(db, orgName);
  if (!actor) return;
  const [emp] = await db.select().from(employees).where(and(eq(employees.orgId, actor.orgId), eq(employees.active, true))).orderBy(asc(employees.name)).limit(1);
  const candidates = await db
    .select({ wo: workOrders, op: workOrderOperations, rate: workCenters.hourlyRate })
    .from(workOrderOperations)
    .innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId))
    .innerJoin(workCenters, eq(workCenters.id, workOrderOperations.workCenterId))
    .where(and(eq(workOrders.orgId, actor.orgId), inArray(workOrders.status, ["released", "in_progress"]), inArray(workOrderOperations.status, ["pending", "in_progress"]), eq(workOrderOperations.backflush, false), sql`${workCenters.hourlyRate} > 0`))
    .orderBy(desc(sql`${workOrderOperations.plannedSetupHours} + ${workOrderOperations.plannedRunHours}`));
  const pick = candidates[0];
  if (!emp || !pick) return;
  const planned = Number(pick.op.plannedSetupHours) + Number(pick.op.plannedRunHours);
  const target = round2(Math.max(planned * 2.5, planned + 1.5));
  const more = round2(target - Number(pick.op.actualHours));
  if (more <= 0) return;
  const first = round2(more / 2);
  await recordLabor(db, actor, { operationId: pick.op.id, employeeId: emp.id, hours: first, notes: "Parts did not fit the fixture; reworked the first few" });
  await recordLabor(db, actor, { operationId: pick.op.id, employeeId: emp.id, hours: round2(more - first), qtyGood: Number(pick.wo.qty) - Number(pick.op.qtyComplete), operationComplete: true });
}

/**
 * An active project well into its hours with its first task ticked off, the
 * rest still open: hours going faster than the tasks. One the walkthrough does
 * not use, so its numbers stay as it tells them.
 */
async function projectOver(db: DbOrTx, orgName: string) {
  const actor = await actorOf(db, orgName);
  if (!actor) return;
  const active = await db
    .select({
      p: projects,
      // Spelled out: a select from one table leaves its columns unqualified, and "id" would be the inner table's.
      hours: sql<number>`coalesce((select sum(e.hours) from time_entries e where e.project_id = "projects"."id"), 0)`.mapWith(Number),
    })
    .from(projects)
    .where(and(eq(projects.orgId, actor.orgId), eq(projects.status, "active"), sql`${projects.budgetHours} between 40 and 240`));
  const fits = [];
  for (const r of active) {
    const tasks = await db.select().from(projectTasks).where(eq(projectTasks.projectId, r.p.id)).orderBy(asc(projectTasks.seq));
    const burn = r.hours / Number(r.p.budgetHours);
    if (tasks.length >= 3 && !tasks.some((t) => t.done || Number(t.estimatedHours) > 0) && burn >= 0.6 && burn <= 0.95) fits.push({ ...r, burn, first: tasks[0] });
  }
  const pick = fits.sort((a, b) => a.burn - b.burn)[0];
  if (pick) await toggleTask(db, actor, pick.first.id);
}

export async function seedFlags(db: DbOrTx) {
  await lateVendor(db, "Northline Kitting & Assembly");
  await lateVendor(db, "Tidewater Restaurant Supply");
  await jobOver(db, "Northline Kitting & Assembly");
  await projectOver(db, "Brightline Electric");
}
