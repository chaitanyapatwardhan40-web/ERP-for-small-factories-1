import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { bomLines, bomRevisions, customers, employees, items, laborEntries, locations, quoteLines, routingOperations, routings, workCenters, workOrderOperations } from "@/lib/db/schema";
import { costAt } from "@/lib/costing";
import { costModels } from "@/modules/items/service";
import { moveStock } from "@/modules/inventory/service";
import { createOrg, registerUser } from "@/modules/platform/service";
import { setupChecklist } from "@/modules/platform/setup";
import { completeWorkOrder, createWorkOrdersForOrder, issueAllMaterials, recordLabor, releaseWorkOrder } from "@/modules/production/service";
import { orderMargin, workOrderMargin } from "@/modules/reports/margin";
import { acceptQuote, confirmOrder, createQuote } from "@/modules/sales/service";
import { shipOrderInFull } from "@/modules/shipping/service";

/**
 * Checkpoint 9: a machine shop signs up, quotes a part it has set up, runs the
 * job and ships it, and every cost agrees with working it out by hand.
 *
 * BRKT-100, quoted and made 40 at a time, overhead 20% of labour:
 *   step     setup        run per part   at the rate
 *   SAW      0.10 h       0.02 h         $55
 *   MILL     0.75 h       0.12 h         $95
 *   DEBURR   -            0.05 h         $45
 *   INSP     0.25 h       0.01 h         $65
 *   setup labour 5.50 + 71.25 + 16.25 = $93.00 a run; run labour 1.10 + 11.40 + 2.25 + 0.65 = $15.40 a part
 *   one part of 40: labour 15.40 + 93/40 = 17.725, overhead 3.545, material (a $4.25 blank) 4.25: 25.52
 *   the job of 40: material 170.00, labour 709.00, overhead 141.80, total 1,020.80
 */
let db: Db;
let actor: { orgId: string; userId: string };
const id: Record<string, string> = {};
const D = "2026-12-10";

beforeAll(async () => {
  db = await createTestDb();
  const user = await registerUser(db, { email: "owner@ridge.example", name: "Sam Ridge", password: "a long enough phrase" });
  const org = await createOrg(db, { name: "Ridge Machining", ownerUserId: user.id, businessType: "machining", overheadPct: 20 });
  actor = { orgId: org.id, userId: user.id };
  const wc = Object.fromEntries((await db.select().from(workCenters).where(eq(workCenters.orgId, org.id))).map((w) => [w.code, w.id]));
  const [main] = await db.select().from(locations).where(and(eq(locations.orgId, org.id), eq(locations.code, "MAIN")));
  id.main = main.id;
  const [cust] = await db.insert(customers).values({ orgId: org.id, code: "C1", name: "Harbor Automation", termsDays: 30 }).returning();
  id.cust = cust.id;
  const [blank] = await db.insert(items).values({ orgId: org.id, sku: "BLANK-6061", name: "6061 blank, 2 x 3 x 0.5", type: "buy", standardCost: 4.25 }).returning();
  const [part] = await db.insert(items).values({ orgId: org.id, sku: "BRKT-100", name: "Bracket", type: "make", batchSize: 25 }).returning();
  id.blank = blank.id;
  id.part = part.id;
  const [rev] = await db.insert(bomRevisions).values({ orgId: org.id, itemId: part.id, rev: "A", status: "active" }).returning();
  await db.insert(bomLines).values({ orgId: org.id, bomRevisionId: rev.id, componentItemId: blank.id, qty: 1 });
  const [rt] = await db.insert(routings).values({ orgId: org.id, itemId: part.id, rev: "A", status: "active" }).returning();
  await db.insert(routingOperations).values([
    { orgId: org.id, routingId: rt.id, seq: 10, name: "Cut blank", workCenterId: wc.SAW, setupHours: 0.1, runHoursPerUnit: 0.02 },
    { orgId: org.id, routingId: rt.id, seq: 20, name: "Mill", workCenterId: wc.MILL, setupHours: 0.75, runHoursPerUnit: 0.12 },
    { orgId: org.id, routingId: rt.id, seq: 30, name: "Deburr", workCenterId: wc.DEBURR, setupHours: 0, runHoursPerUnit: 0.05 },
    { orgId: org.id, routingId: rt.id, seq: 40, name: "Inspect", workCenterId: wc.INSP, setupHours: 0.25, runHoursPerUnit: 0.01 },
  ]);
  await moveStock(db, { orgId: org.id, userId: user.id, itemId: blank.id, locationId: main.id, qty: 40, unitCost: 4.25, type: "receipt", refType: "opening", date: D, glEvent: "inventory.opening" });
  // Paid $28 an hour: the job is costed at the work centers' rates all the same.
  const [emp] = await db.insert(employees).values({ orgId: org.id, name: "Alex Rivera", hourlyRate: 28 }).returning();
  id.emp = emp.id;
});

describe("a machine shop's first job", () => {
  it("asks the new shop to check the work centers sign-up made, until one is changed", async () => {
    const first = await setupChecklist(db, actor.orgId);
    const rates = first.items.find((i) => i.key === "rates")!;
    expect(rates.done).toBe(false);
    expect(rates.hint).toMatch(/OUT is for work sent to vendors \(anodizing, heat treat, plating\)/);
    const [mill] = await db.select().from(workCenters).where(and(eq(workCenters.orgId, actor.orgId), eq(workCenters.code, "MILL")));
    await db.update(workCenters).set({ hourlyRate: 95, updatedAt: new Date(Date.now() + 5000) }).where(eq(workCenters.id, mill.id));
    expect((await setupChecklist(db, actor.orgId)).items.find((i) => i.key === "rates")!.done).toBe(true);
  });

  it("quotes 40 with the setup shared by the 40, and keeps material, labour and overhead apart", async () => {
    // The quote screen's figures, before anything is saved.
    const model = (await costModels(db, actor.orgId, 20))[id.part];
    expect(costAt(model, 40, 20)).toEqual({ material: 4.25, labor: 17.725, outside: 0, overhead: 3.545, total: 25.52 });
    // At the part's own batch of 25 the setup weighs more: 15.40 + 93/25 = 19.12.
    expect(costAt(model, 25, 20).labor).toBe(19.12);
    // Saved without figures (an import, the assistant), the line is costed the same way on the server.
    const quote = await createQuote(db, actor, { customerId: id.cust, quoteDate: D, lines: [{ itemId: id.part, description: "Bracket", qty: 40, marginPct: 30 }] });
    const [line] = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, quote.id));
    expect([Number(line.materialCost), Number(line.laborCost), Number(line.outsideCost), Number(line.overheadCost)]).toEqual([4.25, 17.725, 0, 3.545]);
    // 25.52 / 0.7 = 36.4571, quoted to the cent: 36.46 each.
    expect(Number(line.unitPrice)).toBe(36.46);
    id.quote = quote.id;
  });

  it("estimates the job and the order at the same 1,020.80, to the cent, everywhere", async () => {
    const order = await acceptQuote(db, actor, id.quote, "PO-HA-118");
    await confirmOrder(db, actor, order.id, { overrideCredit: true });
    const [wo] = await createWorkOrdersForOrder(db, actor, order.id);
    id.order = order.id;
    id.wo = wo.id;
    const job = await workOrderMargin(db, actor.orgId, wo.id);
    expect(job.estimate).toEqual({ material: 170, labor: 709, outside: 0, overhead: 141.8, total: 1020.8 });
    const om = await orderMargin(db, actor.orgId, order.id);
    expect(om.estimate.total).toBe(1020.8);
    expect(om.lines[0].estimate).toBe(1020.8);
    expect(om.estimate.labor).toBe(709);
  });

  it("costs the hours at the work centers' rates, so the job differs from its estimate only by the hours", async () => {
    await releaseWorkOrder(db, actor, id.wo);
    expect(await issueAllMaterials(db, actor, id.wo, id.main)).toEqual([]);
    const ops = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, id.wo)).orderBy(workOrderOperations.seq);
    // As planned on the saw, the deburr bench and inspection; the mill takes 0.45 h longer than its 5.55.
    for (const [op, hours] of [
      [ops[0], 0.9],
      [ops[1], 6],
      [ops[2], 2],
      [ops[3], 0.65],
    ] as const)
      await recordLabor(db, actor, { operationId: op.id, employeeId: id.emp, hours, qtyGood: 40, operationComplete: true });
    const rates = (await db.select({ rate: laborEntries.hourlyRate }).from(laborEntries).where(eq(laborEntries.employeeId, id.emp))).map((r) => Number(r.rate)).sort((a, b) => a - b);
    expect(rates).toEqual([45, 55, 65, 95]);
    await completeWorkOrder(db, actor, { workOrderId: id.wo, qtyGood: 40, locationId: id.main, overheadPct: 20 });
    const job = await workOrderMargin(db, actor.orgId, id.wo);
    // Labour 0.9*55 + 6*95 + 2*45 + 0.65*65 = 751.75; overhead 20% = 150.35; material 170: 1,072.10.
    expect(job.actual).toEqual({ material: 170, labor: 751.75, outside: 0, overhead: 150.35, total: 1072.1 });
    expect(job.variance).toMatchObject({ material: 0, labor: 42.75, overhead: 8.55, total: 51.3 });
    expect(job.explain).toMatch(/labour \$42\.75 over/);
    expect(job.explain).not.toMatch(/material/);
  });

  it("ships the job and reads the order's margin from what it really cost", async () => {
    await shipOrderInFull(db, actor, id.order, id.main);
    const om = await orderMargin(db, actor.orgId, id.order);
    expect(om.actual?.total).toBe(1072.1);
    // 40 at 36.46, less what the job cost.
    expect(om.price).toBe(1458.4);
    expect(om.margin).toBe(386.3);
    expect(om.explain).toMatch(/labour/);
  });
});
