/**
 * For checkpoint 11 in the sample companies: a floor worth scheduling.
 *
 * The job shop: the four jobs out at vendors are due back over the next few
 * days; three more customer jobs and three for stock stand in the queues, two
 * of them at the mills behind the job that is running there; one job will
 * miss its date because its parts are still at the passivator; and two stock
 * jobs wait for plate nobody has ordered. The kitting shop: due
 * dates the floor can keep, bar two jobs that are late.
 *
 * Dates here are set a number of days from today and hold on any day of the
 * week (samples.test.ts tries all seven).
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { customers, employees, items, locations, memberships, orgs, purchaseOrderLines, purchaseOrders, salesOrderLines, salesOrders, vendors, workOrderOperations, workOrders } from "./schema";
import { JOB_SHOP } from "./seed-jobshop";
import { createWorkOrder, createWorkOrdersForOrder, issueAllMaterials, recordLabor, releaseWorkOrder } from "@/modules/production/service";
import { confirmOrder, createOrder } from "@/modules/sales/service";
import { addDays, today } from "@/lib/money";

const KITTING = "Northline Kitting & Assembly";
const OPEN = ["planned", "released", "in_progress"] as const;

async function actorOf(db: DbOrTx, orgName: string) {
  const [org] = await db.select().from(orgs).where(eq(orgs.name, orgName));
  if (!org) return null;
  const [owner] = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.orgId, org.id), eq(memberships.role, "owner"))).limit(1);
  return { orgId: org.id, userId: owner.userId };
}

/** A job's due date, and the date promised on the order line it is for. */
async function setDue(db: DbOrTx, wo: { id: string; salesOrderLineId: string | null }, due: string) {
  await db.update(workOrders).set({ dueDate: due }).where(eq(workOrders.id, wo.id));
  if (!wo.salesOrderLineId) return;
  const [line] = await db.update(salesOrderLines).set({ promisedDate: due }).where(eq(salesOrderLines.id, wo.salesOrderLineId)).returning({ orderId: salesOrderLines.orderId });
  if (line) await db.update(salesOrders).set({ promisedDate: due }).where(eq(salesOrders.id, line.orderId));
}

async function jobShopFloor(db: DbOrTx) {
  const actor = await actorOf(db, JOB_SHOP);
  if (!actor) return;
  const T = today();
  const open = await db
    .select({ wo: workOrders, sku: items.sku })
    .from(workOrders)
    .innerJoin(items, eq(items.id, workOrders.itemId))
    .where(and(eq(workOrders.orgId, actor.orgId), inArray(workOrders.status, [...OPEN])))
    .orderBy(asc(workOrders.number));
  const jobFor = (sku: string) => open.find((o) => o.sku === sku)?.wo;

  // Out at vendors: sent a few days ago, back over the next few. The pump shafts went out late and will miss their date.
  const out: [string, number, number][] = [
    // part, back in days, due in days
    ["PM-118", 1, 8],
    ["LPM-220", 2, 9],
    ["TM-3301", 3, 10],
    ["BW-7702", 4, 1],
  ];
  for (const [sku, back, due] of out) {
    const wo = jobFor(sku);
    if (!wo) continue;
    const [po] = await db
      .select({ id: purchaseOrders.id, lead: vendors.leadTimeDays })
      .from(purchaseOrders)
      .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
      .where(and(eq(purchaseOrders.workOrderId, wo.id), eq(purchaseOrders.status, "sent")));
    if (po) {
      const expected = addDays(T, back);
      await db.update(purchaseOrders).set({ orderDate: addDays(expected, -(Number(po.lead) || 5)), expectedDate: expected }).where(eq(purchaseOrders.id, po.id));
      await db.update(purchaseOrderLines).set({ expectedDate: expected }).where(eq(purchaseOrderLines.poId, po.id));
    }
    await setDue(db, wo, addDays(T, due));
  }
  // On the floor and not yet out: dates with the vendor's days in them.
  for (const [sku, due] of [["CR-4415", 15], ["CR-4410", 14], ["HAG-1030", 15]] as [string, number][]) {
    const wo = jobFor(sku);
    if (wo) await setDue(db, wo, addDays(T, due));
  }

  const [main] = await db.select().from(locations).where(and(eq(locations.orgId, actor.orgId), eq(locations.code, "MAIN")));
  const item = Object.fromEntries((await db.select({ id: items.id, sku: items.sku, price: items.salesPrice }).from(items).where(eq(items.orgId, actor.orgId))).map((i) => [i.sku, i]));
  const cust = Object.fromEntries((await db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.orgId, actor.orgId))).map((c) => [c.name, c.id]));
  const [ken] = await db.select().from(employees).where(and(eq(employees.orgId, actor.orgId), eq(employees.name, "Ken Albers")));
  if (!main || !ken) return;
  const stepsOf = (woId: string) => db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, woId)).orderBy(asc(workOrderOperations.seq));
  const hoursOf = (op: typeof workOrderOperations.$inferSelect) => Number((Number(op.plannedSetupHours) + Number(op.plannedRunHours)).toFixed(2));
  /** The first steps of a job done at their planned hours, so it stands at the next one. */
  const doSteps = async (woId: string, qty: number, count: number) => {
    for (const op of (await stepsOf(woId)).slice(0, count)) await recordLabor(db, actor, { operationId: op.id, employeeId: ken.id, hours: hoursOf(op), qtyGood: qty, operationComplete: true });
  };

  // The finger jaws are on the mills now, three hours in.
  const jaws = jobFor("CR-4415");
  if (jaws) {
    const milling = (await stepsOf(jaws.id)).find((o) => o.status === "pending" && !o.outsideVendorId);
    const [pat] = await db.select().from(employees).where(and(eq(employees.orgId, actor.orgId), eq(employees.name, "Pat Nguyen")));
    if (milling && pat) await recordLabor(db, actor, { operationId: milling.id, employeeId: pat.id, hours: 3, qtyGood: 30, operationComplete: false });
  }

  // Three orders taken this week, on the floor: one sawn and turned and waiting for the mills, two not started.
  const taken: [string, string, number, string, number, number, number][] = [
    // part, customer, quantity, their PO, ordered days ago, due in days, steps done
    ["PM-118", "Pinecrest Medical Devices", 40, "PMD-4131", 5, 17, 2],
    ["BW-7702", "Brightwater Pumps", 25, "BWP-4132", 3, 19, 0],
    ["LPM-220", "Lakeview Packaging Machinery", 30, "LPM-4133", 2, 16, 0],
  ];
  for (const [sku, customer, qty, po, ago, due, done] of taken) {
    if (!item[sku] || !cust[customer]) continue;
    const o = await createOrder(db, actor, { customerId: cust[customer], customerPo: po, orderDate: addDays(T, -ago), promisedDate: addDays(T, due), salesRep: "Dan Whitfield", lines: [{ itemId: item[sku].id, qty, unitPrice: Number(item[sku].price) }] });
    await confirmOrder(db, actor, o.id, { overrideCredit: true });
    const [wo] = await createWorkOrdersForOrder(db, actor, o.id);
    await releaseWorkOrder(db, actor, wo.id);
    if (!done) continue;
    await issueAllMaterials(db, actor, wo.id, main.id);
    await doSteps(wo.id, qty, done);
  }

  // For stock, the shop's own products: T-slot nuts sawn and waiting for the mills; soft jaws and fixture plates planned, waiting for plate.
  const stock: [string, number, number, number | null][] = [
    // part, quantity, due in days, steps done (none: planned, not released)
    ["TSN-12", 200, 20, 1],
    ["SJ-6-AL", 48, 22, null],
    ["FP-1218", 6, 26, null],
  ];
  for (const [sku, qty, due, done] of stock) {
    if (!item[sku]) continue;
    const wo = await createWorkOrder(db, actor, { itemId: item[sku].id, qty, dueDate: addDays(T, due), notes: "For stock" });
    if (done === null) continue;
    await releaseWorkOrder(db, actor, wo.id);
    await issueAllMaterials(db, actor, wo.id, main.id);
    await doSteps(wo.id, qty, done);
  }
}

/** The kitting shop finishes what it has open in a few days: its dates say so, bar the two oldest jobs, which are late. */
async function kittingDates(db: DbOrTx) {
  const actor = await actorOf(db, KITTING);
  if (!actor) return;
  const T = today();
  const open = await db
    .select({ id: workOrders.id, salesOrderLineId: workOrders.salesOrderLineId, due: workOrders.dueDate })
    .from(workOrders)
    .where(and(eq(workOrders.orgId, actor.orgId), inArray(workOrders.status, [...OPEN])))
    .orderBy(asc(workOrders.dueDate), asc(workOrders.number));
  for (const [i, wo] of open.entries()) {
    if (i < 2) await setDue(db, wo, addDays(T, i - 3));
    else if (!wo.due || wo.due < addDays(T, 7)) await setDue(db, wo, addDays(T, 7 + (i % 5)));
  }
}

/** The days a shop in the United States is usually closed, for the year ahead: a holiday on a weekend is taken the working day beside it. */
export function usualDaysOff(from: string, days = 400): string[] {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d, 12));
  /** The nth of a weekday in a month; n = -1 for the last. */
  const nth = (y: number, m: number, weekday: number, n: number) => {
    if (n < 0) {
      const last = day(y, m + 1, 0);
      return day(y, m, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
    }
    const first = day(y, m, 1);
    return day(y, m, 1 + ((weekday - first.getUTCDay() + 7) % 7) + (n - 1) * 7);
  };
  const observed = (d: Date) => (d.getUTCDay() === 6 ? new Date(d.getTime() - 86_400_000) : d.getUTCDay() === 0 ? new Date(d.getTime() + 86_400_000) : d);
  const year = Number(from.slice(0, 4));
  const out: string[] = [];
  for (const y of [year, year + 1, year + 2]) {
    const thanksgiving = nth(y, 11, 4, 4);
    out.push(
      iso(observed(day(y, 1, 1))),
      iso(nth(y, 5, 1, -1)),
      iso(observed(day(y, 7, 4))),
      iso(nth(y, 9, 1, 1)),
      iso(thanksgiving),
      iso(new Date(thanksgiving.getTime() + 86_400_000)),
      iso(observed(day(y, 12, 25))),
    );
  }
  const until = addDays(from, days);
  return [...new Set(out)].filter((d) => d >= from && d <= until).sort();
}

export async function seedSchedule(db: DbOrTx) {
  await jobShopFloor(db);
  await kittingDates(db);
  // Both shops work Monday to Friday and close for the usual holidays.
  const closed = usualDaysOff(today());
  for (const name of [JOB_SHOP, KITTING]) {
    const [org] = await db.select().from(orgs).where(eq(orgs.name, name));
    if (org) await db.update(orgs).set({ settings: { ...org.settings, calendar: { days: [1, 2, 3, 4, 5], closed } } }).where(eq(orgs.id, org.id));
  }
}
