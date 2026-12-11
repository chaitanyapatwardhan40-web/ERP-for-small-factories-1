import { beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { bomLines, bomRevisions, customers, employees, items, locations, orgs, purchaseOrderLines, routingOperations, routings, vendors, workCenters, workOrderMaterials, workOrderOperations, workOrders } from "@/lib/db/schema";
import { today } from "@/lib/money";
import { daysBetween, DEFAULT_CALENDAR, plusDays, workingDayOnOrAfter } from "@/lib/schedule";
import { moveStock } from "@/modules/inventory/service";
import { createOrg, registerUser } from "@/modules/platform/service";
import { createWorkOrder, createWorkOrdersForOrder, recordLabor, releaseWorkOrder, updateWorkOrder } from "@/modules/production/service";
import { createPurchaseOrder, receivePurchaseOrder, setPoStatus } from "@/modules/purchasing/service";
import { confirmOrder, createOrder, createQuote, promiseOrder, updateOrderHeader } from "@/modules/sales/service";
import { winQuote } from "@/modules/sales/win";
import { interpret } from "@/modules/assistant/service";
import { flagsFor } from "@/modules/flags/service";
import { jobsFor } from "@/modules/frontline/work";
import { salesOrderLines, salesOrders, quoteLines } from "@/lib/db/schema";
import { clearQueueOrder, loadSchedule, moveInQueue, nextUp, orderShipDates, quoteShipDates, reorderQueue, saveCalendar, ScheduleError, shipDateWords, shipDates, useLoadLeadTimes } from "@/modules/schedule/service";

/**
 * Checkpoint 11: the schedule. Every date here is worked out by hand from the
 * hours on each step and eight hours a day at each work center, with today
 * fixed on Monday 14 December 2026.
 *
 * PART, 40 at a time: saw 2 h, mill 8 h, inspect 2 h. In days: 0.25, 1, 0.25.
 *   one job alone   saw Mon, mill Mon to Tue, inspect Tue: done Tue 15, out Wed 16
 */
let db: Db;
const TODAY = "2026-12-14";
let n = 0;

type Shop = { actor: { orgId: string; userId: string }; id: Record<string, string> };

/** A machine shop with one part (saw, mill, inspect), one part that goes out for anodizing, and blanks on the shelf. */
async function shop(blanks = 1000): Promise<Shop> {
  n++;
  const user = await registerUser(db, { email: `owner${n}@sched.example`, name: "Ana Brooks", password: "a long enough phrase" });
  const org = await createOrg(db, { name: `Schedule Test ${n}`, ownerUserId: user.id, businessType: "machining", overheadPct: 20 });
  const actor = { orgId: org.id, userId: user.id };
  const wc = Object.fromEntries((await db.select().from(workCenters).where(eq(workCenters.orgId, org.id))).map((w) => [w.code, w.id]));
  const [main] = await db.select().from(locations).where(and(eq(locations.orgId, org.id), eq(locations.code, "MAIN")));
  const [cust] = await db.insert(customers).values({ orgId: org.id, code: "C1", name: "Cobalt Robotics", termsDays: 30 }).returning();
  const [metals] = await db.insert(vendors).values({ orgId: org.id, code: "V1", name: "Lakeshore Metals", termsDays: 30, leadTimeDays: 4 }).returning();
  const [anod] = await db.insert(vendors).values({ orgId: org.id, code: "V2", name: "Great Lakes Anodizing", termsDays: 30, leadTimeDays: 5 }).returning();
  const [blank] = await db.insert(items).values({ orgId: org.id, sku: "BLANK", name: "6061 blank", type: "buy", standardCost: 4, preferredVendorId: metals.id }).returning();
  const [part] = await db.insert(items).values({ orgId: org.id, sku: "PART", name: "Bracket", type: "make", salesPrice: 40 }).returning();
  const [plated] = await db.insert(items).values({ orgId: org.id, sku: "PLATED", name: "Anodized cover", type: "make", salesPrice: 60 }).returning();
  const [emp] = await db.insert(employees).values({ orgId: org.id, name: "Rosa Diaz", hourlyRate: 30 }).returning();
  for (const it of [part, plated]) {
    const [rev] = await db.insert(bomRevisions).values({ orgId: org.id, itemId: it.id, rev: "A", status: "active" }).returning();
    await db.insert(bomLines).values({ orgId: org.id, bomRevisionId: rev.id, componentItemId: blank.id, qty: 1 });
  }
  const [r1] = await db.insert(routings).values({ orgId: org.id, itemId: part.id, rev: "A", status: "active" }).returning();
  await db.insert(routingOperations).values([
    { orgId: org.id, routingId: r1.id, seq: 10, name: "Saw", workCenterId: wc.SAW, setupHours: 1, runHoursPerUnit: 0.025 },
    { orgId: org.id, routingId: r1.id, seq: 20, name: "Mill", workCenterId: wc.MILL, setupHours: 0, runHoursPerUnit: 0.2 },
    { orgId: org.id, routingId: r1.id, seq: 30, name: "Inspect", workCenterId: wc.INSP, setupHours: 1, runHoursPerUnit: 0.025 },
  ]);
  const [r2] = await db.insert(routings).values({ orgId: org.id, itemId: plated.id, rev: "A", status: "active" }).returning();
  await db.insert(routingOperations).values([
    { orgId: org.id, routingId: r2.id, seq: 10, name: "Saw", workCenterId: wc.SAW, setupHours: 2, runHoursPerUnit: 0 },
    { orgId: org.id, routingId: r2.id, seq: 20, name: "Anodize", workCenterId: null, setupHours: 0, runHoursPerUnit: 0, outsideVendorId: anod.id, outsideCostPerUnit: 2 },
    { orgId: org.id, routingId: r2.id, seq: 30, name: "Inspect", workCenterId: wc.INSP, setupHours: 2, runHoursPerUnit: 0 },
  ]);
  if (blanks > 0) await moveStock(db, { orgId: org.id, userId: user.id, itemId: blank.id, locationId: main.id, qty: blanks, unitCost: 4, type: "receipt", refType: "opening", date: "2026-12-01", glEvent: "inventory.opening" });
  return { actor, id: { main: main.id, cust: cust.id, metals: metals.id, anod: anod.id, blank: blank.id, part: part.id, plated: plated.id, emp: emp.id, ...wc } };
}

const job = async (s: Shop, itemId: string, qty: number, dueDate: string | null) => {
  const wo = await createWorkOrder(db, s.actor, { itemId, qty, dueDate });
  await releaseWorkOrder(db, s.actor, wo.id);
  return wo;
};
const opsOf = (woId: string) => db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, woId)).orderBy(asc(workOrderOperations.seq));
const days = (steps: { name: string; startOn: string; endOn: string }[]) => steps.map((x) => `${x.name} ${x.startOn.slice(8)}-${x.endOn.slice(8)}`).join(", ");

beforeAll(async () => {
  db = await createTestDb();
});

describe("dates for every step", () => {
  let s: Shop;
  let a: typeof workOrders.$inferSelect;
  let b: typeof workOrders.$inferSelect;
  let c: typeof workOrders.$inferSelect;
  let mill: Record<string, string>;

  it("gives one job's steps their days from each work center's hours", async () => {
    s = await shop();
    a = await job(s, s.id.part, 40, "2026-12-18");
    const plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    const j = plan.byJob.get(a.id)!;
    expect(days(j.steps)).toBe("Saw 14-14, Mill 14-15, Inspect 15-15");
    expect(j).toMatchObject({ finishOn: "2026-12-15", shipOn: "2026-12-16", daysLate: 0, waitsUntil: null });
    expect(plan.centers.find((x) => x.code === "MILL")).toMatchObject({ loadHours: 8, freeOn: "2026-12-15", manual: false });
  });

  it("runs the job due first first, and says what each step waits for", async () => {
    // A is due Friday; B is due Tuesday and C Wednesday, so each work center takes B, then C, then A.
    b = await job(s, s.id.part, 40, "2026-12-15");
    c = await job(s, s.id.part, 40, "2026-12-16");
    const plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    expect(days(plan.byJob.get(b.id)!.steps)).toBe("Saw 14-14, Mill 14-15, Inspect 15-15");
    expect(days(plan.byJob.get(c.id)!.steps)).toBe("Saw 14-14, Mill 15-16, Inspect 16-16");
    expect(days(plan.byJob.get(a.id)!.steps)).toBe("Saw 14-14, Mill 16-17, Inspect 17-17");
    expect(plan.jobs.map((j) => [j.number, j.finishOn, j.daysLate])).toEqual([
      [b.number, "2026-12-15", 0],
      [c.number, "2026-12-16", 0],
      [a.number, "2026-12-17", 0],
    ]);
    const rows = plan.centers.find((x) => x.code === "MILL")!.rows;
    expect(rows.map((r) => r.job.number)).toEqual([b.number, c.number, a.number]);
    // Nothing is at the mill yet: every job has to be sawn first.
    expect(rows.map((r) => [r.here, r.note])).toEqual([
      [false, "after Saw, Mon, Dec 14"],
      [false, "after Saw, Mon, Dec 14"],
      [false, "after Saw, Mon, Dec 14"],
    ]);
    expect(plan.centers.find((x) => x.code === "SAW")!.rows.map((r) => r.here)).toEqual([true, true, true]);
    mill = Object.fromEntries(await Promise.all([a, b, c].map(async (w) => [w.number, (await opsOf(w.id))[1].id] as const)));
  });

  it("moves the dates when the queue is put in another order, and marks the job that will now be late", async () => {
    // A first at the mill, by hand. B is sawn first and gets there first, so the mill starts it; A is next, and C waits a day longer.
    await reorderQueue(db, s.actor, s.id.MILL, [mill[a.number], mill[b.number], mill[c.number]]);
    let plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    const m = plan.centers.find((x) => x.code === "MILL")!;
    expect(m.manual).toBe(true);
    expect(m.rows.map((r) => r.job.number)).toEqual([a.number, b.number, c.number]);
    expect(m.next.map((r) => r.job.number)).toEqual([b.number, a.number, c.number]);
    expect(days(plan.byJob.get(a.id)!.steps)).toBe("Saw 14-14, Mill 15-16, Inspect 16-16");
    expect(days(plan.byJob.get(c.id)!.steps)).toBe("Saw 14-14, Mill 16-17, Inspect 17-17");
    expect(plan.byJob.get(c.id)).toMatchObject({ finishOn: "2026-12-17", daysLate: 1 });
    expect(plan.byJob.get(a.id)!.daysLate).toBe(0);

    // C first: B is already at the mill when it comes free, so B runs, then C. C is on time again, and A still makes Friday.
    await moveInQueue(db, s.actor, mill[c.number], "top", TODAY);
    plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    const run = async () => (await loadSchedule(db, s.actor.orgId, { today: TODAY })).centers.find((x) => x.code === "MILL")!.next.map((r) => r.job.number);
    expect(plan.centers.find((x) => x.code === "MILL")!.rows.map((r) => r.job.number)).toEqual([c.number, b.number, a.number]);
    expect(await run()).toEqual([b.number, c.number, a.number]);
    expect(plan.jobs.map((j) => [j.number, j.finishOn, j.daysLate])).toEqual([
      [b.number, "2026-12-15", 0],
      [c.number, "2026-12-16", 0],
      [a.number, "2026-12-17", 0],
    ]);
    // One later, one earlier: where it was. The moves are made in the order the steps run.
    await moveInQueue(db, s.actor, mill[c.number], "down", TODAY);
    expect(await run()).toEqual([b.number, a.number, c.number]);
    await moveInQueue(db, s.actor, mill[c.number], "up", TODAY);
    expect(await run()).toEqual([b.number, c.number, a.number]);
  });

  it("slots a new job into a hand-set queue by its due date, and goes back to due-date order when asked", async () => {
    // Due Monday the 14th: ahead of everything in the hand-set order that is due later.
    const d = await job(s, s.id.part, 40, "2026-12-14");
    let plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    expect(plan.centers.find((x) => x.code === "MILL")!.rows.map((r) => [r.job.number, r.ranked])).toEqual([
      [d.number, false],
      [b.number, true],
      [c.number, true],
      [a.number, true],
    ]);
    await clearQueueOrder(db, s.actor, s.id.MILL);
    plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    const m = plan.centers.find((x) => x.code === "MILL")!;
    expect(m.manual).toBe(false);
    expect(m.rows.map((r) => r.job.number)).toEqual([d.number, b.number, c.number, a.number]);
    // Four days of milling for the four of them: the last is done Friday, the day it is due.
    expect(plan.byJob.get(a.id)).toMatchObject({ finishOn: "2026-12-18", daysLate: 0 });
    expect(plan.byJob.get(b.id)).toMatchObject({ finishOn: "2026-12-16", daysLate: 1 });
  });

  it("leaves a running step where it is, and refuses a step from another work center", async () => {
    const [saw] = await opsOf(b.id);
    await recordLabor(db, s.actor, { operationId: saw.id, employeeId: s.id.emp, hours: 0.5, qtyGood: 0, operationComplete: false });
    const plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    const sawRows = plan.centers.find((x) => x.code === "SAW")!.rows;
    // Running comes first whatever its due date; it has 1.5 of its 2 hours left.
    expect(sawRows[0]).toMatchObject({ here: true, note: null, step: { status: "in_progress", hoursLeft: 1.5 } });
    expect(sawRows[0].job.number).toBe(b.number);
    await expect(moveInQueue(db, s.actor, saw.id, "top", TODAY)).rejects.toThrow(/running/);
    await expect(reorderQueue(db, s.actor, "00000000-0000-4000-8000-000000000000", [saw.id])).rejects.toThrow(ScheduleError);
    // A mill step handed to the saw's queue is ignored.
    await reorderQueue(db, s.actor, s.id.SAW, [mill[a.number]]);
    expect((await opsOf(a.id))[1].queueRank).toBeNull();
  });
});

describe("what a job waits for", () => {
  let s: Shop;
  let w: typeof workOrders.$inferSelect;

  it("holds a job for material that is not ordered, by the part's lead time", async () => {
    // 40 blanks on the shelf and two jobs of 40: the one due first gets them.
    s = await shop(40);
    const first = await job(s, s.id.part, 40, "2026-12-16");
    w = await job(s, s.id.part, 40, "2026-12-30");
    const plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    expect(plan.byJob.get(first.id)).toMatchObject({ waitsUntil: null, finishOn: "2026-12-15" });
    // Lakeshore takes 4 days: Friday the 18th. Saw Friday, mill Friday to Monday, inspect Monday.
    const j = plan.byJob.get(w.id)!;
    expect(j).toMatchObject({ waitsUntil: "2026-12-18", waitsFor: "BLANK not ordered yet", finishOn: "2026-12-21", shipOn: "2026-12-22" });
    expect(days(j.steps)).toBe("Saw 18-18, Mill 18-21, Inspect 21-21");
    const row = plan.centers.find((x) => x.code === "SAW")!.rows.find((r) => r.job.woId === w.id)!;
    expect(row).toMatchObject({ here: false, note: "material Fri, Dec 18: BLANK not ordered yet" });
  });

  it("takes the date of the PO once the material is on order", async () => {
    const po = await createPurchaseOrder(db, s.actor, { vendorId: s.id.metals, orderDate: TODAY, expectedDate: "2026-12-16", lines: [{ itemId: s.id.blank, qty: 40, unitCost: 4 }] });
    await setPoStatus(db, s.actor, po.id, "sent");
    const j = (await loadSchedule(db, s.actor.orgId, { today: TODAY })).byJob.get(w.id)!;
    expect(j).toMatchObject({ waitsUntil: "2026-12-16", waitsFor: `BLANK on ${po.number}`, finishOn: "2026-12-17" });
    expect(days(j.steps)).toBe("Saw 16-16, Mill 16-17, Inspect 17-17");
  });

  it("holds up only the step that uses a part, when the BOM names the step", async () => {
    // The blank is used at the mill (step 20): the job is sawn Monday and waits there for Wednesday's delivery.
    await db.update(workOrderMaterials).set({ opSeq: 20 }).where(eq(workOrderMaterials.workOrderId, w.id));
    const plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    const j = plan.byJob.get(w.id)!;
    expect(days(j.steps)).toBe("Saw 14-14, Mill 16-16, Inspect 17-17");
    expect(j).toMatchObject({ waitsUntil: "2026-12-16", finishOn: "2026-12-17" });
    expect(plan.centers.find((x) => x.code === "SAW")!.rows.find((r) => r.job.woId === w.id)).toMatchObject({ here: true, note: null });
    expect(plan.centers.find((x) => x.code === "MILL")!.rows.find((r) => r.job.woId === w.id)!.note).toMatch(/^material Wed, Dec 16: BLANK on PO-/);
    await db.update(workOrderMaterials).set({ opSeq: null }).where(eq(workOrderMaterials.workOrderId, w.id));
  });

  it("holds a job until the day it is held to", async () => {
    await updateWorkOrder(db, s.actor, w.id, { scheduledStart: "2026-12-21" });
    const plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    expect(plan.byJob.get(w.id)).toMatchObject({ waitsUntil: "2026-12-21", waitsFor: "held", finishOn: "2026-12-22" });
    expect(plan.centers.find((x) => x.code === "SAW")!.rows.find((r) => r.job.woId === w.id)!.note).toBe("held until Mon, Dec 21");
    await updateWorkOrder(db, s.actor, w.id, { scheduledStart: null });
  });

  it("counts a vendor's days for a step done outside, then the PO's date once the parts are out", async () => {
    const out = await job(s, s.id.plated, 10, "2026-12-31");
    // Blanks for it too, so material is not what it waits for.
    await moveStock(db, { orgId: s.actor.orgId, userId: s.actor.userId, itemId: s.id.blank, locationId: s.id.main, qty: 100, unitCost: 4, type: "receipt", refType: "opening", date: "2026-12-10", glEvent: "inventory.opening" });
    let plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    let j = plan.byJob.get(out.id)!;
    // Sawn Monday and out that day; the anodizer takes 5 days, so back Saturday, which is Monday the 21st; inspected the day after.
    expect(days(j.steps)).toBe("Saw 14-14, Anodize 14-21, Inspect 22-22");
    expect(j.steps[1]).toMatchObject({ vendor: "Great Lakes Anodizing", center: null, out: false, po: null });
    expect(plan.outside.map((r) => [r.job.number, r.step.out])).toEqual([[out.number, false]]);

    const [saw, anodize] = await opsOf(out.id);
    await recordLabor(db, s.actor, { operationId: saw.id, employeeId: s.id.emp, hours: 2, qtyGood: 10, operationComplete: true });
    const po = await createPurchaseOrder(db, s.actor, { vendorId: s.id.anod, orderDate: TODAY, expectedDate: "2026-12-17", workOrderId: out.id, lines: [{ itemId: s.id.plated, description: "Anodize: PLATED", qty: 10, unitCost: 2 }] });
    await setPoStatus(db, s.actor, po.id, "sent");
    plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    j = plan.byJob.get(out.id)!;
    expect(days(j.steps)).toBe("Anodize 14-17, Inspect 18-18");
    expect(j.steps[0]).toMatchObject({ out: true, po: { id: po.id, number: po.number } });
    expect(j).toMatchObject({ finishOn: "2026-12-18", shipOn: "2026-12-21" });

    // Overdue from the vendor: counted as back today, so the plan does not run in the past.
    j = (await loadSchedule(db, s.actor.orgId, { today: "2026-12-21" })).byJob.get(out.id)!;
    expect(days(j.steps)).toBe("Anodize 21-21, Inspect 22-22");

    // Back in: nothing left to wait for but the inspection.
    const lines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
    await receivePurchaseOrder(db, s.actor, { poId: po.id, receivedAt: new Date(`${TODAY}T15:00:00Z`), lines: lines.map((l) => ({ poLineId: l.id, qty: Number(l.qty), locationId: s.id.main })) });
    await db.update(workOrderOperations).set({ status: "complete" }).where(eq(workOrderOperations.id, anodize.id));
    j = (await loadSchedule(db, s.actor.orgId, { today: TODAY })).byJob.get(out.id)!;
    expect(days(j.steps)).toBe("Inspect 14-14");
  });

  it("works only the days the shop works", async () => {
    const t = await shop();
    const one = await job(t, t.id.part, 40, "2026-12-31");
    // Monday to Thursday, and closed Tuesday the 15th.
    const [o] = await db.select().from(orgs).where(eq(orgs.id, t.actor.orgId));
    await db.update(orgs).set({ settings: { ...o.settings, calendar: { days: [1, 2, 3, 4], closed: ["2026-12-15"] } } }).where(eq(orgs.id, o.id));
    let j = (await loadSchedule(db, t.actor.orgId, { today: TODAY })).byJob.get(one.id)!;
    expect(days(j.steps)).toBe("Saw 14-14, Mill 14-16, Inspect 16-16");
    expect(j.shipOn).toBe("2026-12-17");
    // Asked on a day off, the plan starts the next day the shop works; a second job behind it runs into the next week.
    const two = await job(t, t.id.part, 40, "2026-12-31");
    const plan = await loadSchedule(db, t.actor.orgId, { today: "2026-12-15" });
    j = plan.byJob.get(two.id)!;
    expect(days(j.steps)).toBe("Saw 16-16, Mill 17-21, Inspect 21-21");
    expect(j.shipOn).toBe("2026-12-22");
  });
});

describe("when could it ship", () => {
  let s: Shop;
  let long: typeof workOrders.$inferSelect;

  it("offers the date a job entered today would get, ahead of work that can wait", async () => {
    s = await shop();
    // A job for Friday, and 80 for stock with no date: three days of milling between them.
    const fri = await job(s, s.id.part, 40, "2026-12-18");
    const stock = await job(s, s.id.part, 80, null);
    let plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    expect(plan.byJob.get(fri.id)!.finishOn).toBe("2026-12-15");
    expect(plan.byJob.get(stock.id)!.finishOn).toBe("2026-12-17");
    // 40 more, asked today: milled first, done Tuesday, out Wednesday. Friday's job still makes Friday, and the stock job waits.
    const d = await shipDates(db, s.actor.orgId, [{ key: "x", label: "PART", qty: 40, itemId: s.id.part }], { today: TODAY });
    expect(d.shipOn).toBe("2026-12-16");
    expect(d.lines[0]).toMatchObject({ shipOn: "2026-12-16", days: 2, workingDays: 2, fromShelf: false, material: null });
    expect(shipDateWords(d.lines[0])).toBe("Saw Mon, Dec 14 · Mill Mon, Dec 14 to Tue, Dec 15 · Inspect Tue, Dec 15.");
    // Asking changes nothing.
    plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    expect(plan.jobs).toHaveLength(2);
    expect(plan.byJob.get(stock.id)!.finishOn).toBe("2026-12-17");
  });

  it("keeps the promise once the order is entered: the job is done the day before", async () => {
    const o = await createOrder(db, s.actor, { customerId: s.id.cust, orderDate: TODAY, promisedDate: "2026-12-16", lines: [{ itemId: s.id.part, qty: 40, unitPrice: 40 }] });
    await confirmOrder(db, s.actor, o.id, { overrideCredit: true });
    const [wo] = await createWorkOrdersForOrder(db, s.actor, o.id);
    const plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    const j = plan.byJob.get(wo.id)!;
    expect(j).toMatchObject({ due: "2026-12-16", finishOn: "2026-12-15", shipOn: "2026-12-16", daysLate: 0, order: { number: o.number, customer: "Cobalt Robotics", promised: "2026-12-16" } });
    // Nobody with a date was made late by it.
    expect(plan.jobs.filter((x) => x.daysLate > 0)).toEqual([]);
    const od = await orderShipDates(db, s.actor.orgId, o.id, { today: TODAY });
    expect(od.shipOn).toBe("2026-12-16");
    expect(od.lines[0]).toMatchObject({ sku: "PART", promised: "2026-12-16", shipOn: "2026-12-16", asked: null });
    expect(od.lines[0].job!.number).toBe(wo.number);
  });

  it("does not offer a date that would make a job with no slack late", async () => {
    // A fresh shop: 120 due Thursday, three days of milling, done Thursday with nothing to spare.
    s = await shop();
    long = await job(s, s.id.part, 120, "2026-12-17");
    expect((await loadSchedule(db, s.actor.orgId, { today: TODAY })).byJob.get(long.id)).toMatchObject({ finishOn: "2026-12-17", daysLate: 0 });
    // 40 more could be out Wednesday if they went first, and the 120 would then miss Thursday. So: behind it, out Monday.
    const d = await shipDates(db, s.actor.orgId, [{ key: "x", label: "PART", qty: 40, itemId: s.id.part }], { today: TODAY });
    expect(d.lines[0]).toMatchObject({ shipOn: "2026-12-21", days: 7, workingDays: 5 });
    expect(shipDateWords(d.lines[0])).toBe("Saw Mon, Dec 14 · Mill Thu, Dec 17 to Fri, Dec 18 · Inspect Fri, Dec 18.");
    // With a day to spare on the 120 (due Friday), the 40 go first and both make their dates.
    await updateWorkOrder(db, s.actor, long.id, { dueDate: "2026-12-18" });
    const e = await shipDates(db, s.actor.orgId, [{ key: "x", label: "PART", qty: 40, itemId: s.id.part }], { today: TODAY });
    expect(e.lines[0].shipOn).toBe("2026-12-16");
  });

  it("dates each line of an order on its own, and ships from the shelf what is on the shelf", async () => {
    // 25 finished parts on the shelf that no order has a claim on.
    await moveStock(db, { orgId: s.actor.orgId, userId: s.actor.userId, itemId: s.id.plated, locationId: s.id.main, qty: 25, unitCost: 20, type: "receipt", refType: "opening", date: "2026-12-10", glEvent: "inventory.opening" });
    const d = await shipDates(
      db,
      s.actor.orgId,
      [
        { key: "a", label: "PLATED", qty: 20, itemId: s.id.plated },
        { key: "b", label: "PLATED", qty: 10, itemId: s.id.plated },
        { key: "c", label: "BLANK", qty: 5, itemId: s.id.blank },
      ],
      { today: TODAY },
    );
    // 20 from the shelf tomorrow; the next 10 are more than the 5 left, so they are made: saw, out for 5 days, inspect.
    expect(d.lines.map((l) => [l.key, l.fromShelf, l.shipOn])).toEqual([
      ["a", true, "2026-12-15"],
      ["b", false, "2026-12-23"],
      ["c", true, "2026-12-15"],
    ]);
    expect(shipDateWords(d.lines[0])).toBe("On the shelf now.");
    expect(shipDateWords(d.lines[1])).toBe("Saw Mon, Dec 14 · out at Great Lakes Anodizing to Mon, Dec 21 · Inspect Tue, Dec 22.");
    expect(d.shipOn).toBe("2026-12-23");
  });

  it("dates a part that exists only as an estimate, with stock never bought before a week away", async () => {
    const d = await shipDates(
      db,
      s.actor.orgId,
      [
        {
          key: "new",
          label: "CR-4520",
          qty: 16,
          estimate: {
            material: [{ itemId: null, description: "Brass bar 1 in", uom: "ea", unitCost: 30, per: 0.25 }],
            steps: [
              { name: "Saw blanks", workCenterId: s.id.SAW, setupHours: 0, runMinutes: 15, vendorId: null, outsideCost: 0 },
              { name: "Anodize", workCenterId: null, setupHours: 0, runMinutes: 0, vendorId: s.id.anod, outsideCost: 2 },
            ],
          },
        },
      ],
      { today: TODAY },
    );
    // The bar is not in Items: ordered today, a week away (Monday the 21st). Sawn that day, out 5 days to Saturday, back Monday the 28th.
    expect(d.lines[0]).toMatchObject({ shipOn: "2026-12-29", material: { on: "2026-12-21", text: "Brass bar 1 in not ordered yet" } });
    expect(shipDateWords(d.lines[0])).toBe("material Mon, Dec 21 (Brass bar 1 in not ordered yet) · Saw blanks Mon, Dec 21 · out at Great Lakes Anodizing to Mon, Dec 28.");
  });
});

describe("promising from the load", () => {
  let s: Shop;
  let quoteId: string;

  it("shows a quote's lines against the load, and the lead time quoted against what the load allows", async () => {
    s = await shop();
    // Two days of milling already on the schedule, due Wednesday.
    await job(s, s.id.part, 80, "2026-12-16");
    const q = await createQuote(db, s.actor, { customerId: s.id.cust, quoteDate: TODAY, lines: [{ itemId: s.id.part, description: "Bracket", qty: 40, leadTimeDays: 2 }, { description: "Expedite fee", qty: 1, unitPrice: 50 }] });
    quoteId = q.id;
    const d = await quoteShipDates(db, s.actor.orgId, q.id, { today: TODAY });
    // Behind the 80: saw Monday, mill Wednesday to Thursday, inspect Thursday; out Friday, 4 days from today, against the 2 quoted.
    expect(d.lines.map((l) => [l.lineNo, l.label, l.quotedDays, l.date?.shipOn ?? null, l.longer])).toEqual([
      [1, "PART", 2, "2026-12-18", true],
      [2, "Expedite fee", 14, null, false],
    ]);
    // The promise goes by the part's lead time: the fee's 14 days (what a line gets when none is typed) is not a wait for anything.
    expect(d).toMatchObject({ shipOn: "2026-12-18", quotedBy: "2026-12-16", promise: "2026-12-18" });
    expect(await useLoadLeadTimes(db, s.actor, q.id, { today: TODAY })).toBe(1);
    const [line] = await db.select().from(quoteLines).where(and(eq(quoteLines.quoteId, q.id), eq(quoteLines.lineNo, 1)));
    expect(line.leadTimeDays).toBe(4);
    // Asked again, there is nothing to change, and the lead time quoted is the promise.
    expect(await useLoadLeadTimes(db, s.actor, q.id, { today: TODAY })).toBe(0);
    expect((await quoteShipDates(db, s.actor.orgId, q.id, { today: TODAY })).promise).toBe("2026-12-18");
  });

  it("wins the quote with the date offered: the order, its lines and the job carry it, and the job makes it", async () => {
    const won = await winQuote(db, s.actor, quoteId, { customerPo: "CR-1", promisedDate: "2026-12-18" });
    expect(won.order.promisedDate).toBe("2026-12-18");
    expect(won.jobs).toHaveLength(1);
    expect(won.jobs[0].dueDate).toBe("2026-12-18");
    const j = (await loadSchedule(db, s.actor.orgId, { today: TODAY })).byJob.get(won.jobs[0].id)!;
    expect(j).toMatchObject({ finishOn: "2026-12-17", shipOn: "2026-12-18", daysLate: 0 });

    // The customer asks for Wednesday the 16th instead: the order says how late that would be, and promising the schedule's day puts it right.
    await updateOrderHeader(db, s.actor, won.order.id, { promisedDate: "2026-12-16" }, "customer asked");
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, won.jobs[0].id));
    expect(wo.dueDate).toBe("2026-12-16");
    const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, won.order.id));
    expect(lines.filter((l) => l.promisedDate === "2026-12-16")).toHaveLength(lines.length);
    // Due the same day as the 80 now, it still runs after them (the older job first) and is a day late.
    let od = await orderShipDates(db, s.actor.orgId, won.order.id, { today: TODAY });
    const made = od.lines.find((l) => l.sku === "PART")!;
    expect(made.job).toMatchObject({ finishOn: "2026-12-17", daysLate: 1 });
    expect(od.shipOn).toBe("2026-12-18");
    await promiseOrder(db, s.actor, won.order.id, od.shipOn!);
    const [o] = await db.select().from(salesOrders).where(eq(salesOrders.id, won.order.id));
    expect(o.promisedDate).toBe("2026-12-18");
    od = await orderShipDates(db, s.actor.orgId, won.order.id, { today: TODAY });
    expect(od.lines.find((l) => l.sku === "PART")!.job).toMatchObject({ due: "2026-12-18", daysLate: 0 });
  });

  it("with no date given at the win, promises the lead time quoted, or what the load allows at the quantity won", async () => {
    // These run on the real day: winning a quote dates the order today. So they check what holds on any day.
    const now = today();
    const t = await shop();
    const q = await createQuote(db, t.actor, { customerId: t.id.cust, quoteDate: now, lines: [{ itemId: t.id.part, description: "Bracket", qty: 40, leadTimeDays: 6, breaks: [{ qty: 400 }] }] });
    // 40 are done in two working days: the six days quoted stand, moved to a day the shop works.
    const first = await winQuote(db, t.actor, q.id, {});
    expect(first.order.promisedDate).toBe(workingDayOnOrAfter(DEFAULT_CALENDAR, plusDays(now, 6)));
    expect(first.jobs[0].dueDate).toBe(first.order.promisedDate);
    // 400 on the next quote: ten days of milling behind the first job cannot be done in six. The promise is the day the job can ship.
    const q2 = await createQuote(db, t.actor, { customerId: t.id.cust, quoteDate: now, lines: [{ itemId: t.id.part, description: "Bracket", qty: 40, leadTimeDays: 6, breaks: [{ qty: 400 }] }] });
    const won = await winQuote(db, t.actor, q2.id, { qtys: { [q2.lines[0].id]: 400 } });
    expect(Number(won.jobs[0].qty)).toBe(400);
    const j = (await loadSchedule(db, t.actor.orgId)).byJob.get(won.jobs[0].id)!;
    expect(won.order.promisedDate).toBe(j.shipOn);
    expect(j).toMatchObject({ due: j.shipOn, daysLate: 0 });
    expect(daysBetween(now, won.order.promisedDate!)).toBeGreaterThan(12);
    const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, won.order.id));
    expect(lines.every((l) => l.promisedDate === won.order.promisedDate)).toBe(true);
  });

  it("flags the job that will miss its date, with what is left on it", async () => {
    const late = await job(s, s.id.plated, 10, "2026-12-16");
    const flags = (await flagsFor(db, s.actor.orgId, { asOf: TODAY })).filter((f) => f.kind === "job_late");
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ key: `job_late:${late.id}`, title: `${late.number} (PLATED) will be 6 days late`, href: `/work-orders/${late.id}` });
    expect(flags[0].evidence).toBe("Due Wed, Dec 16, for stock; as scheduled it is done Tue, Dec 22. What is left: Saw Mon, Dec 14 · out at Great Lakes Anodizing to Mon, Dec 21 · Inspect Tue, Dec 22.");
  });

  it("lists each work center's next jobs for the floor, in the order they run, without jobs not released", async () => {
    const planned = await createWorkOrder(db, s.actor, { itemId: s.id.part, qty: 40, dueDate: "2026-12-15" });
    const plan = await loadSchedule(db, s.actor.orgId, { today: TODAY });
    // Not released, it is on the schedule (first at the saw: it is due first) and not on the floor's list.
    expect(plan.centers.find((c) => c.code === "SAW")!.next[0].job.number).toBe(planned.number);
    const up = nextUp(plan, 3);
    expect(up.map((c) => c.code).sort()).toEqual(["INSP", "MILL", "SAW"]);
    for (const c of up) {
      expect(c.rows.length).toBeLessThanOrEqual(3);
      expect(c.rows.map((r) => r.job.number)).not.toContain(planned.number);
    }
    const floor = await jobsFor(db, s.actor.orgId, s.id.emp, { all: true, today: TODAY });
    const saw = floor.groups.find((g) => g.name === "Saw")!;
    expect(saw.jobs.map((j) => j.woNumber)).toEqual(up.find((c) => c.code === "SAW")!.rows.map((r) => r.job.number));
    expect(saw.jobs.every((j) => j.plan && j.plan.here)).toBe(true);
    // Work centers by name.
    expect(floor.groups.map((g) => g.name)).toEqual(["CNC mill", "Inspection", "Saw"]);
    // The anodizing step is listed only once the parts are ready to go out.
    expect(floor.groups.some((g) => g.id === "outside")).toBe(false);
  });

  it("answers the same questions in the assistant", async () => {
    const ctx = { ...s.actor, role: "owner", locked: false } as never;
    const ask = (await interpret(db, ctx, "when can we ship 40 PART", { pathname: "/" })) as { type: string; title: string; lines: string[]; href: string };
    expect(ask.type).toBe("answer");
    expect(ask.title).toMatch(/^PART × 40 could ship \w{3}, \w{3} \d+$/);
    expect(ask.lines[0]).toMatch(/^(Today|\d+ days? from today), if it were ordered now\.$/);
    expect(ask.lines[1]).toMatch(/^Saw .+ · Mill .+ · Inspect .+\.$/);
    expect(((await interpret(db, ctx, "ship date for PART x 40", { pathname: "/" })) as { title: string }).title).toBe(ask.title);
    expect(((await interpret(db, ctx, "when can we ship 5 nothing-like-this", { pathname: "/" })) as { type: string }).type).toBe("help");
    const late = (await interpret(db, ctx, "late jobs", { pathname: "/" })) as { type: string; title: string; rows: { label: string; detail: string }[] };
    expect(late.title).toMatch(/^\d+ jobs? will miss (its date|their dates)$/);
    expect(late.rows[0].detail).toMatch(/due \w{3}, \w{3} \d+, done \w{3}, \w{3} \d+: \d+ days? late · /);
    const mill = (await interpret(db, ctx, "schedule for mill", { pathname: "/" })) as { type: string; title: string; rows: { label: string; detail: string }[] };
    expect(mill.title).toMatch(/^.*[Mm]ill.*: \d+ steps?, [\d.,]+ h, clear /);
    expect(mill.rows[0].label).toMatch(/^1\. WO-\d+$/);
    // "schedule" alone opens the screen; asked as a question it is answered.
    expect(await interpret(db, ctx, "schedule", { pathname: "/" })).toMatchObject({ type: "navigate", href: "/schedule" });
    const all = (await interpret(db, ctx, "what's on the schedule", { pathname: "/" })) as { type: string; title: string; rows: { label: string; detail: string }[] };
    expect(all.title).toMatch(/^\d+ open jobs, (\d+ will be late|none late)$/);
    expect(all.rows.length).toBeGreaterThanOrEqual(3);
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.orgId, s.actor.orgId)).orderBy(asc(workOrders.number)).limit(1);
    const when = (await interpret(db, ctx, `when will ${wo.number} be done`, { pathname: "/" })) as { type: string; title: string; lines: string[] };
    expect(when.title).toMatch(new RegExp(`^${wo.number} is done \\w{3}, \\w{3} \\d+ and can ship \\w{3}, \\w{3} \\d+$`));
  });

  it("changes the days the shop works, and refuses a week with no working day", async () => {
    const cal = await saveCalendar(db, s.actor, { days: [1, 2, 3, 4], addClosed: "2026-12-24" });
    expect(cal).toEqual({ days: [1, 2, 3, 4], closed: ["2026-12-24"] });
    expect((await saveCalendar(db, s.actor, { removeClosed: "2026-12-24" })).closed).toEqual([]);
    await expect(saveCalendar(db, s.actor, { days: [] })).rejects.toThrow(/at least one day/);
    expect((await loadSchedule(db, s.actor.orgId, { today: TODAY })).calendar.days).toEqual([1, 2, 3, 4]);
  });
});
