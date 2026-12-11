import { beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { attachments, bomLines, bomRevisions, customers, employees, items, quoteLines, quotes, routingOperations, routings, salesOrderLines, salesOrders, vendors, workCenters, workOrderOperations, workOrders } from "@/lib/db/schema";
import { costAt } from "@/lib/costing";
import { estimateModel, perFromOne, type Estimate } from "@/lib/estimate";
import { costModels } from "@/modules/items/service";
import { createOrg, registerUser } from "@/modules/platform/service";
import { recordLabor, releaseWorkOrder } from "@/modules/production/service";
import { orderMargin, workOrderMargin } from "@/modules/reports/margin";
import { createQuote, SalesError, updateQuote } from "@/modules/sales/service";
import { winQuote } from "@/modules/sales/win";
import { hoursVariance, partHistories } from "@/modules/sales/history";
import { workCenterRates } from "@/modules/sales/estimate";
import { renderSampleDrawing, sampleDrawingFromKey, sampleDrawingKey } from "@/modules/documents/sample-drawing";
import { execute, interpret } from "@/modules/assistant/service";

/**
 * Checkpoint 10: a part the shop has never made, quoted from its drawing at
 * three quantities, won at one of them, and turned into the part, its routing
 * and material, the order and the job without typing anything again.
 *
 * CR-4520 rev B, sensor bracket, overhead 20% of labour, margin 35%:
 *   material  6061 plate 12 x 24 x 0.5 at $96.00, 16 parts from one: 0.0625 each = 6.00
 *             helicoil insert 1/4-20 (new stock) at $0.85, 2 a part      = 1.70   → 7.70
 *   steps     SAW     setup 0.25 h  run 1.5 min (0.025 h)   at $55
 *             MILL    setup 1.50 h  run 12 min  (0.2 h)     at $95
 *             DEBURR                run 3 min   (0.05 h)    at $45
 *             anodize outside at $2.40 a part
 *             INSP    setup 0.25 h  run 1 min   (0.0167 h)  at $65
 *   setup labour 13.75 + 142.50 + 16.25 = 172.50 a run; run labour 1.375 + 19 + 2.25 + 1.0855 = 23.7105 a part
 *   25:  labour 23.7105 + 6.90 = 30.6105, overhead 6.1221, total 46.8326, price 72.05 (cost / 0.65, to the cent)
 *   50:  labour 23.7105 + 3.45 = 27.1605, overhead 5.4321, total 42.6926, price 65.68
 *   100: labour 23.7105 + 1.725 = 25.4355, overhead 5.0871, total 40.6226, price 62.50
 */
let db: Db;
let actor: { orgId: string; userId: string };
const id: Record<string, string> = {};
const D = "2026-12-10";
let estimate: Estimate;

beforeAll(async () => {
  db = await createTestDb();
  const user = await registerUser(db, { email: "owner@millbrook.example", name: "Ana Brooks", password: "a long enough phrase" });
  const org = await createOrg(db, { name: "Test Machine & Fab", ownerUserId: user.id, businessType: "machining", overheadPct: 20 });
  actor = { orgId: org.id, userId: user.id };
  const wc = Object.fromEntries((await db.select().from(workCenters).where(eq(workCenters.orgId, org.id))).map((w) => [w.code, w.id]));
  const [cust] = await db.insert(customers).values({ orgId: org.id, code: "C1", name: "Cobalt Robotics", termsDays: 30 }).returning();
  const [held] = await db.insert(customers).values({ orgId: org.id, code: "C2", name: "Slow Pay Inc", termsDays: 30, creditHold: true }).returning();
  const [plate] = await db.insert(items).values({ orgId: org.id, sku: "PLATE-6061-500", name: "6061 plate 12 x 24 x 0.5", type: "buy", standardCost: 96 }).returning();
  const [anod] = await db.insert(vendors).values({ orgId: org.id, code: "V1", name: "Great Lakes Anodizing", termsDays: 30 }).returning();
  const [emp] = await db.insert(employees).values({ orgId: org.id, name: "Rosa Diaz", hourlyRate: 30 }).returning();
  Object.assign(id, { cust: cust.id, held: held.id, plate: plate.id, anod: anod.id, emp: emp.id, SAW: wc.SAW, MILL: wc.MILL, DEBURR: wc.DEBURR, INSP: wc.INSP });
  estimate = {
    material: [
      { itemId: plate.id, description: "6061 plate 12 x 24 x 0.5", uom: "ea", unitCost: 96, per: 0, fromOne: 16 },
      { itemId: null, description: "Helicoil insert 1/4-20", uom: "ea", unitCost: 0.85, per: 2 },
    ],
    steps: [
      { name: "Saw blanks", workCenterId: wc.SAW, setupHours: 0.25, runMinutes: 1.5, vendorId: null, outsideCost: 0 },
      { name: "Mill complete", workCenterId: wc.MILL, setupHours: 1.5, runMinutes: 12, vendorId: null, outsideCost: 0 },
      { name: "Deburr", workCenterId: wc.DEBURR, setupHours: 0, runMinutes: 3, vendorId: null, outsideCost: 0 },
      { name: "Anodize black", workCenterId: null, setupHours: 0, runMinutes: 0, vendorId: anod.id, outsideCost: 2.4 },
      { name: "Inspect", workCenterId: wc.INSP, setupHours: 0.25, runMinutes: 1, vendorId: null, outsideCost: 0 },
    ],
  };
});

const costsOf = (l: typeof quoteLines.$inferSelect) => [Number(l.materialCost), Number(l.laborCost), Number(l.outsideCost), Number(l.overheadCost)];

describe("quoting a part the shop has never made", () => {
  it("costs the estimate as its routing and BOM will, with the setup spread over each quantity", async () => {
    expect(perFromOne(16)).toBe(0.0625);
    const model = estimateModel({ ...estimate, material: [{ ...estimate.material[0], per: perFromOne(16) }, estimate.material[1]] }, await workCenterRates(db, actor.orgId));
    expect(model.material).toBe(7.7);
    expect(model.outside).toBe(2.4);
    expect(model.setupLabor).toBeCloseTo(172.5, 10);
    expect(model.runLabor).toBeCloseTo(23.7105, 10);
    expect(costAt(model, 25, 20)).toEqual({ material: 7.7, labor: 30.6105, outside: 2.4, overhead: 6.1221, total: 46.8326 });
    expect(costAt(model, 100, 20).total).toBe(40.6226);
  });

  it("asks for a part number before an estimate is saved, and for the item when the number is already in Items", async () => {
    await expect(createQuote(db, actor, { customerId: id.cust, quoteDate: D, lines: [{ description: "Sensor bracket", qty: 25, marginPct: 35, estimate }] })).rejects.toThrow(/give the part its number/);
    await expect(createQuote(db, actor, { customerId: id.cust, quoteDate: D, lines: [{ description: "Plate", qty: 1, partNo: "plate-6061-500", unitPrice: 100 }] })).rejects.toThrow(/PLATE-6061-500 is already in Items/);
  });

  it("saves the line costed on the server at 25, 50 and 100, whatever the form sent", async () => {
    const quote = await createQuote(db, actor, {
      customerId: id.cust,
      quoteDate: D,
      customerRfq: "CR-RFQ-77",
      lines: [
        // A form that sent the wrong cost is corrected: the estimate decides.
        { description: "Sensor bracket", partNo: "CR-4520", revision: "B", qty: 25, marginPct: 35, materialCost: 1, laborCost: 1, estimate, breaks: [{ qty: 100 }, { qty: 50 }, { qty: 25 }] },
        { description: "First article inspection report", qty: 1, unitPrice: 150 },
      ],
    });
    id.quote = quote.id;
    const [line, charge] = quote.lines;
    id.line = line.id;
    expect(line.partNo).toBe("CR-4520");
    expect(line.revision).toBe("B");
    expect(costsOf(line)).toEqual([7.7, 30.6105, 2.4, 6.1221]);
    expect(Number(line.unitPrice)).toBe(72.05);
    // The 25 asked for twice is the line's own quantity; the others in order.
    expect(line.breaks.map((b) => [b.qty, b.unitPrice])).toEqual([
      [50, 65.68],
      [100, 62.5],
    ]);
    expect(line.breaks[0]).toMatchObject({ materialCost: 7.7, laborCost: 27.1605, outsideCost: 2.4, overheadCost: 5.4321 });
    // The stock's cost comes from Items, and 16 from one is kept as 0.0625 a part.
    expect(line.estimate!.material[0]).toMatchObject({ unitCost: 96, per: 0.0625, fromOne: 16, uom: "ea" });
    expect(Number(charge.unitPrice)).toBe(150);
    // The total is the line's own quantity: 25 x 72.05 + 150.
    const [q] = await db.select().from(quotes).where(eq(quotes.id, quote.id));
    expect(Number(q.subtotal)).toBe(1951.25);
  });

  it("keeps a line's id when the quote is edited, so its drawing stays; a removed line takes its files with it", async () => {
    const d = { company: "Cobalt Robotics", partNo: "CR-4520", rev: "B", title: "Sensor bracket", material: "6061-T6", finish: "ANODIZE BLACK" };
    await db.insert(attachments).values({ orgId: actor.orgId, entityType: "quote-line", entityId: id.line, filename: "CR-4520-B.pdf", mime: "application/pdf", storageKey: sampleDrawingKey(d), revision: "B", kind: "drawing" });
    const [line, charge] = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, id.quote)).orderBy(asc(quoteLines.lineNo));
    const keep = { id: line.id, description: line.description, partNo: "CR-4520", revision: "B", qty: 25, marginPct: 35, estimate, breaks: [{ qty: 50 }, { qty: 100 }] };
    // Edited with a third line, then with the charge removed.
    await updateQuote(db, actor, id.quote, { customerId: id.cust, quoteDate: D, lines: [keep, { id: charge.id, description: charge.description, qty: 1, unitPrice: 150 }, { description: "Spare line", qty: 1, unitPrice: 10 }] });
    const spare = (await db.select().from(quoteLines).where(eq(quoteLines.quoteId, id.quote))).find((l) => l.description === "Spare line")!;
    await db.insert(attachments).values({ orgId: actor.orgId, entityType: "quote-line", entityId: spare.id, filename: "spare.pdf", storageKey: "local:x/spare.pdf" });
    const saved = await updateQuote(db, actor, id.quote, { customerId: id.cust, quoteDate: D, lines: [keep, { id: charge.id, description: charge.description, qty: 1, unitPrice: 150 }] });
    expect(saved.map((l) => l.id)).toEqual([line.id, charge.id]);
    const files = await db.select().from(attachments).where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, "quote-line")));
    expect(files.map((f) => f.filename)).toEqual(["CR-4520-B.pdf"]);
    // An id from somewhere else is not taken over: the line gets a new one.
    const again = await updateQuote(db, actor, id.quote, { customerId: id.cust, quoteDate: D, lines: [keep, { id: "00000000-0000-4000-8000-000000000001", description: charge.description, qty: 1, unitPrice: 150 }] });
    expect(again[1].id).not.toBe("00000000-0000-4000-8000-000000000001");
    id.charge = again[1].id;
  });

  it("draws a sample drawing from its key, with the part number and revision on it", async () => {
    const d = { company: "Cobalt Robotics", partNo: "CR-4520", rev: "B", title: "Sensor bracket", material: "6061-T6", finish: null };
    expect(sampleDrawingFromKey(sampleDrawingKey(d))).toEqual(d);
    const pdf = await renderSampleDrawing(d);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1500);
  });
});

describe("winning it", () => {
  it("makes the part, its routing and material, the order and the job in one step, at the quantity ordered", async () => {
    const won = await winQuote(db, actor, id.quote, { customerPo: "CR-PO-5512", qtys: { [id.line]: 50 } });
    expect(won.held).toBeNull();
    expect(won.jobs).toHaveLength(1);
    // The part, with the number, revision and drawing the customer sent, run 50 at a time at the price won.
    const [part] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, "CR-4520")));
    expect(part).toMatchObject({ type: "make", name: "Sensor bracket", revision: "B", drawingNumber: "CR-4520" });
    expect([Number(part.batchSize), Number(part.salesPrice), Number(part.standardCost)]).toEqual([50, 65.68, 42.6926]);
    const [rev] = await db.select().from(bomRevisions).where(eq(bomRevisions.itemId, part.id));
    const bom = await db.select({ sku: items.sku, qty: bomLines.qty, cost: items.standardCost, type: items.type }).from(bomLines).innerJoin(items, eq(items.id, bomLines.componentItemId)).where(eq(bomLines.bomRevisionId, rev.id)).orderBy(asc(bomLines.position));
    expect(bom.map((b) => [b.sku, Number(b.qty)])).toEqual([
      ["PLATE-6061-500", 0.0625],
      ["HELICOIL-INSERT-1-4-20", 2],
    ]);
    expect(bom[1]).toMatchObject({ type: "buy" });
    expect(Number(bom[1].cost)).toBe(0.85);
    const [rt] = await db.select().from(routings).where(eq(routings.itemId, part.id));
    const ops = await db.select().from(routingOperations).where(eq(routingOperations.routingId, rt.id)).orderBy(asc(routingOperations.seq));
    expect(ops.map((o) => [o.seq, o.name, Number(o.setupHours), Number(o.runHoursPerUnit), Number(o.outsideCostPerUnit)])).toEqual([
      [10, "Saw blanks", 0.25, 0.025, 0],
      [20, "Mill complete", 1.5, 0.2, 0],
      [30, "Deburr", 0, 0.05, 0],
      [40, "Anodize black", 0, 0, 2.4],
      [50, "Inspect", 0.25, 0.0167, 0],
    ]);
    expect(ops[3].outsideVendorId).toBe(id.anod);
    // The drawing went with it.
    const drawings = await db.select().from(attachments).where(and(eq(attachments.entityType, "item"), eq(attachments.entityId, part.id)));
    expect(drawings.map((f) => [f.filename, f.revision, f.kind])).toEqual([["CR-4520-B.pdf", "B", "drawing"]]);
    // The charge became a service item.
    const [svc] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.type, "service")));
    expect(svc.sku).toBe("SVC-FIRST-ARTICLE-INSPECTION-REP");
    // The order: confirmed, in production, 50 at 65.68 and the report at 150.
    const [order] = await db.select().from(salesOrders).where(eq(salesOrders.id, won.order.id));
    expect(order.status).toBe("in_production");
    expect(order.customerPo).toBe("CR-PO-5512");
    const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, order.id)).orderBy(asc(salesOrderLines.lineNo));
    expect(lines.map((l) => [Number(l.qty), Number(l.unitPrice)])).toEqual([
      [50, 65.68],
      [1, 150],
    ]);
    // The quote now shows what was won, with the other quantities beside it.
    const [ql] = await db.select().from(quoteLines).where(eq(quoteLines.id, id.line));
    expect([Number(ql.qty), Number(ql.unitPrice), ql.itemId]).toEqual([50, 65.68, part.id]);
    expect(ql.breaks.map((b) => b.qty)).toEqual([25, 100]);
    const [q] = await db.select().from(quotes).where(eq(quotes.id, id.quote));
    expect([q.status, Number(q.subtotal)]).toEqual(["accepted", 3434]);
    // The job: 50 off, the steps and their planned hours from the estimate.
    const [wo] = won.jobs;
    expect(Number(wo.qty)).toBe(50);
    const woOps = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id)).orderBy(asc(workOrderOperations.seq));
    expect(woOps.map((o) => [Number(o.plannedSetupHours), Number(o.plannedRunHours)])).toEqual([
      [0.25, 1.25],
      [1.5, 10],
      [0, 2.5],
      [0, 0],
      [0.25, 0.835],
    ]);
    id.part = part.id;
    id.wo = wo.id;
    id.order = order.id;
  });

  it("estimates the job and the order at the same 2,134.63, the cost quoted at 50", async () => {
    const job = await workOrderMargin(db, actor.orgId, id.wo);
    expect(job.estimate.total).toBe(2134.63);
    const order = await orderMargin(db, actor.orgId, id.order);
    expect(order.lines[0].estimate).toBe(2134.63);
    // A repeat quote for the part now costs it from its own routing at its batch of 50: the same 42.6926.
    const model = (await costModels(db, actor.orgId, 20))[id.part];
    expect(costAt(model, 50, 20).total).toBe(42.6926);
  });

  it("uses the same service item when the same charge is won again", async () => {
    const q = await createQuote(db, actor, { customerId: id.cust, quoteDate: D, lines: [{ description: "first article inspection report", qty: 1, unitPrice: 175 }] });
    const won = await winQuote(db, actor, q.id, {});
    const services = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.type, "service")));
    expect(services).toHaveLength(1);
    const [line] = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, won.order.id));
    expect([line.itemId, Number(line.unitPrice)]).toEqual([services[0].id, 175]);
  });

  it("stops at a credit hold: the order waits as a draft with the reason, and no job is made", async () => {
    const q = await createQuote(db, actor, { customerId: id.held, quoteDate: D, lines: [{ itemId: id.part, description: "Sensor bracket", qty: 10, marginPct: 35 }] });
    const won = await winQuote(db, actor, q.id, {});
    expect(won.held).toMatch(/on credit hold/);
    expect(won.jobs).toEqual([]);
    const [order] = await db.select().from(salesOrders).where(eq(salesOrders.id, won.order.id));
    expect([order.status, order.holdReason]).toEqual(["draft", "Customer on credit hold"]);
    expect(await db.select().from(workOrders).where(eq(workOrders.itemId, id.part))).toHaveLength(1);
  });

  it("refuses a quantity the line was not quoted at", async () => {
    const q = await createQuote(db, actor, { customerId: id.cust, quoteDate: D, lines: [{ itemId: id.part, description: "Sensor bracket", qty: 10, marginPct: 35, breaks: [{ qty: 20 }] }] });
    const [line] = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, q.id));
    await expect(winQuote(db, actor, q.id, { qtys: { [line.id]: 30 } })).rejects.toThrow(SalesError);
  });
});

describe("quoting it again", () => {
  it("shows the last price to each customer and the last job's hours against its estimate", async () => {
    const ops = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, id.wo)).orderBy(asc(workOrderOperations.seq));
    // Saw, deburr and inspect on the estimate, the mill 2 hours over: 16.585 h planned, 18.585 h clocked.
    await releaseWorkOrder(db, actor, id.wo);
    const clocked = [1.5, 13.5, 2.5, 0, 1.085];
    for (const [i, op] of ops.entries()) if (clocked[i]) await recordLabor(db, actor, { operationId: op.id, employeeId: id.emp, hours: clocked[i], qtyGood: 50, operationComplete: true });
    await db.update(workOrders).set({ status: "complete", qtyComplete: 50, completedAt: new Date(`${D}T16:00:00Z`) }).where(eq(workOrders.id, id.wo));
    const h = (await partHistories(db, actor.orgId, [id.part]))[id.part];
    expect(h.lastSale).toMatchObject({ qty: 50, unitPrice: 65.68, customer: "Cobalt Robotics" });
    expect(h.byCustomer[id.cust].unitPrice).toBe(65.68);
    expect(h.lastJob).toMatchObject({ qty: 50, estHours: 16.585, actualHours: 18.585 });
    expect(h.lastJob!.steps[1]).toEqual({ name: "Mill complete", est: 11.5, actual: 13.5 });
    expect(hoursVariance(h.lastJob!)).toBe("+12%");
    // Nothing to say about a part never sold or made.
    expect(await partHistories(db, actor.orgId, [id.plate])).toEqual({});
  });

  it("answers \"history CR-4520\" from the same history", async () => {
    const ctx = { ...actor, role: "owner", locked: false } as never;
    const r = (await interpret(db, ctx, "history cr-4520", { pathname: "/" })) as { type: string; title: string; lines: string[] };
    expect(r.type).toBe("answer");
    expect(r.title).toBe("CR-4520: last sold at $65.68");
    expect(r.lines[1]).toMatch(/^Last job WO-\d+, 50 made: estimated 16\.585 h, took 18\.585 h \(\+12%\)\.$/);
    expect(r.lines).toContain("Mill complete: 11.5 h estimated, 13.5 h clocked");
  });
});

describe("winning it from the assistant", () => {
  it("says what winning does, then makes the part, the order and the job", async () => {
    const ctx = { ...actor, role: "owner", locked: false } as never;
    const q = await createQuote(db, actor, { customerId: id.cust, quoteDate: D, lines: [{ description: "Gripper finger", partNo: "CR-4610", revision: "A", qty: 20, marginPct: 35, estimate }] });
    const r = (await interpret(db, ctx, `${q.number} won`, { pathname: "/" })) as { type: string; summary: string[]; action: { command: string; args: Record<string, unknown> } };
    expect(r.type).toBe("confirm");
    expect(r.summary).toEqual(["Creates the sales order from the quote lines", "The new part becomes an item with the routing and material from the estimate", "Confirms the order after the credit check, and makes the work orders for made parts"]);
    const done = await execute(db, ctx, r.action.command, r.action.args);
    expect(done.message).toMatch(/^Order SO-\d+ confirmed, with work order WO-\d+\.$/);
    const [part] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, "CR-4610")));
    // The helicoils typed in again are the stock the first part's win added, not a second item.
    expect(await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.name, "Helicoil insert 1/4-20")))).toHaveLength(1);
    expect(Number(part.standardCost)).toBe(costAt(estimateModel({ ...estimate, material: [{ ...estimate.material[0], per: 0.0625 }, { ...estimate.material[1], itemId: (await db.select().from(items).where(eq(items.sku, "HELICOIL-INSERT-1-4-20")))[0].id }] }, await workCenterRates(db, actor.orgId)), 20, 20).total);
  });
});
