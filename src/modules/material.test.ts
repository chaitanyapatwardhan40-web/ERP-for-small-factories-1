import { beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { attachments, bomLines, bomRevisions, customers, employees, inspectionPlans, inspections, items, journalEntries, journalLines, locations, lots, messages, orgs, purchaseOrderLines, purchaseOrders, routingOperations, routings, users, vendorItems, vendors, workCenters, workOrderOperations, workOrders } from "@/lib/db/schema";
import { balanceOfSubtype, seedBooks } from "@/modules/books/service";
import { inventoryLedgerValue, onHand } from "@/modules/inventory/service";
import { createBillFromPo, createPurchaseOrder, linesWithoutLot, receivePurchaseOrder, sendOutside, setPoStatus, shortageReport, updatePurchaseOrder } from "@/modules/purchasing/service";
import { confirmOrder, createOrder } from "@/modules/sales/service";
import { completeWorkOrder, createWorkOrder, createWorkOrdersForOrder, issueAllMaterials, issueMaterial, recordLabor, releaseWorkOrder } from "@/modules/production/service";
import { shipOrderInFull } from "@/modules/shipping/service";
import { jobTrace, listLots, lotCounts, lotStory, shipmentPaperwork } from "@/modules/trace/service";
import { composePaperworkEmail, sendPaperwork } from "@/modules/trace/send";
import { documentToken, paperworkToken, parseDocumentToken, parsePaperworkToken } from "@/modules/messages/service";
import { perFromOne } from "@/lib/estimate";
import { fenced } from "@/lib/db/fence";
import { mergeRecords } from "@/modules/parties/dedupe";
import { boughtWords, buyUnit, costPerBuy, costPerStock, qtyWords, toBuy, toStock, unitWord } from "@/lib/units";

let db: Db;
let actor: { orgId: string; userId: string };
let main: string;
const id: Record<string, string> = {};
const D = "2026-11-16";

beforeAll(async () => {
  db = await createTestDb();
  const [org] = await db.insert(orgs).values({ name: "Bar Shop", slug: "bar" }).returning();
  const [user] = await db.insert(users).values({ email: "o@bar.test", name: "Owner", passwordHash: "x" }).returning();
  actor = { orgId: org.id, userId: user.id };
  await seedBooks(db, org.id, 2026);
  const [loc] = await db.insert(locations).values({ orgId: org.id, code: "MAIN", name: "Main stock" }).returning();
  main = loc.id;
  const [metal] = await db.insert(vendors).values({ orgId: org.id, code: "V1", name: "Lakeshore Metals", termsDays: 30, leadTimeDays: 5 }).returning();
  id.metal = metal.id;
  // Bar kept by the inch and bought by the 12 ft bar; inserts kept each and bought by the box of 3 (so the price does not divide).
  const [bar] = await db.insert(items).values({ orgId: org.id, sku: "BAR", name: "6061 round bar 1.5 in", type: "buy", uom: "in", purchaseUom: "bar", purchaseFactor: 144, trackLots: true, reorderPoint: 300, preferredVendorId: metal.id }).returning();
  const [insert] = await db.insert(items).values({ orgId: org.id, sku: "INSERT", name: "Thread insert", type: "buy", uom: "ea", purchaseUom: "box", purchaseFactor: 3 }).returning();
  const [plate] = await db.insert(items).values({ orgId: org.id, sku: "PLATE", name: "Plate", type: "buy", uom: "ea", standardCost: 96 }).returning();
  Object.assign(id, { bar: bar.id, insert: insert.id, plate: plate.id });
  await db.insert(vendorItems).values({ orgId: org.id, vendorId: metal.id, itemId: bar.id, vendorPartNo: "LM-6061-150", lastCost: 74.4, preferred: true });
});

const linesOf = (poId: string) => db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, poId)).orderBy(asc(purchaseOrderLines.lineNo));
/** Debits less credits posted for one kind of event. */
async function posted(event: string) {
  const rows = await db
    .select({ n: sql<number>`count(distinct ${journalEntries.id})`.mapWith(Number), amount: sql<number>`coalesce(sum(${journalLines.debit}), 0)`.mapWith(Number) })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalEntries.orgId, actor.orgId), eq(journalEntries.event, event)));
  return rows[0];
}

describe("units: bought in one, stocked in another", () => {
  it("says a unit the way it is said", () => {
    expect(buyUnit({ uom: "in", purchaseUom: "bar", purchaseFactor: 144 })).toEqual({ uom: "bar", factor: 144, converts: true });
    // No other unit, the same unit, or one for one: the part is bought as it is stocked.
    expect(buyUnit({ uom: "ea" })).toEqual({ uom: "ea", factor: 1, converts: false });
    expect(buyUnit({ uom: "ea", purchaseUom: "EA", purchaseFactor: 12 }).converts).toBe(false);
    expect(buyUnit({ uom: "ft", purchaseUom: "spool", purchaseFactor: 1 }).converts).toBe(false);
    expect(toStock(5, 144)).toBe(720);
    // Nobody buys a third of a bar: 300 in needs three.
    expect(toBuy(300, 144)).toBe(3);
    expect(toBuy(288, 144)).toBe(2);
    expect(toBuy(0.5, 144)).toBe(1);
    // A foot of wire can be bought in part; a plate cannot.
    expect(toBuy(37.5, 1)).toBe(37.5);
    expect(toBuy(37.5, 1, "ft")).toBe(37.5);
    expect(toBuy(11.32, 1, "ea")).toBe(12);
    expect(toBuy(12, 1, "ea")).toBe(12);
    expect(costPerStock(74.4, 144)).toBe(0.5167);
    expect(costPerBuy(0.52, 144)).toBe(74.88);
    expect([unitWord(1, "bar"), unitWord(5, "bar"), unitWord(3, "box"), unitWord(720, "in"), unitWord(12, "ea"), unitWord(2, "pcs")]).toEqual(["bar", "bars", "boxes", "in", "ea", "pcs"]);
    expect(qtyWords(5, "bar")).toBe("5 bars");
    expect(qtyWords(1728, "in")).toBe("1,728 in");
    expect(boughtWords({ uom: "in", purchaseUom: "bar", purchaseFactor: 144 })).toBe("by the bar; 1 bar = 144 in");
    expect(boughtWords({ uom: "ea" })).toBe("");
  });

  it("writes a PO line in the unit bought, at the vendor's price for one", async () => {
    const po = await createPurchaseOrder(db, actor, { vendorId: id.metal, orderDate: D, lines: [{ itemId: id.bar, qty: 5 }, { itemId: id.plate, qty: 2 }, { description: "Cut charge", qty: 1, unitCost: 15 }] });
    const [bar, plate, cut] = await linesOf(po.id);
    expect([bar.uom, Number(bar.stockFactor), Number(bar.unitCost), bar.vendorPartNo]).toEqual(["bar", 144, 74.4, "LM-6061-150"]);
    // A part with no other unit is bought in its own; a charge has none.
    expect([plate.uom, Number(plate.stockFactor), Number(plate.unitCost)]).toEqual(["ea", 1, 96]);
    expect([cut.uom, Number(cut.stockFactor)]).toEqual([null, 1]);
    expect(Number(po.subtotal)).toBe(5 * 74.4 + 2 * 96 + 15);
    id.po = po.id;
  });

  it("puts five bars on the shelf as 720 inches, and the books keep every cent", async () => {
    await setPoStatus(db, actor, id.po, "sent");
    const [bar, plate] = await linesOf(id.po);
    // By hand: $74.40 / 144 in = $0.51666..., kept as $0.5167 an inch. 720 in x $0.5167 = $372.024 on the shelf.
    // The PO says 5 x $74.40 = $372.00, and that is what the bill will clear. The 2.4 cents between them are posted.
    await receivePurchaseOrder(db, actor, { poId: id.po, lines: [{ poLineId: bar.id, qty: 5, lotNumber: "H48213", locationId: main }, { poLineId: plate.id, qty: 2, locationId: main }] });
    expect(await onHand(db, actor.orgId, id.bar)).toBe(720);
    const [it] = await db.select().from(items).where(eq(items.id, id.bar));
    expect([Number(it.avgCost), Number(it.lastCost)]).toEqual([0.5167, 0.5167]);
    const shelf = await inventoryLedgerValue(db, actor.orgId);
    expect(shelf).toBe(372.024 + 192);
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(shelf);
    expect(await balanceOfSubtype(db, actor.orgId, "accrued_purchases")).toBe(372 + 192);
    expect(await posted("purchase.unit_rounding")).toEqual({ n: 1, amount: 0.024 });
    expect(await balanceOfSubtype(db, actor.orgId, "cogs")).toBe(-0.024);
    // The vendor's price list stays a price for one bar.
    const [vp] = await db.select().from(vendorItems).where(and(eq(vendorItems.vendorId, id.metal), eq(vendorItems.itemId, id.bar)));
    expect(Number(vp.lastCost)).toBe(74.4);
    // The bill clears what was accrued, to the cent.
    const bill = await createBillFromPo(db, actor, { poId: id.po, billDate: D });
    expect(Number(bill.total)).toBe(372 + 192 + 15);
    expect(await balanceOfSubtype(db, actor.orgId, "accrued_purchases")).toBe(0);
  });

  it("posts the cents the other way when the shelf comes out under the PO", async () => {
    // A box of 3 at $10.00: $3.3333 each, so three on the shelf are worth $9.9999 and the PO says $10.00.
    const po = await createPurchaseOrder(db, actor, { vendorId: id.metal, orderDate: D, lines: [{ itemId: id.insert, qty: 1, unitCost: 10 }] });
    await setPoStatus(db, actor, po.id, "sent");
    const [l] = await linesOf(po.id);
    const before = { inv: await balanceOfSubtype(db, actor.orgId, "inventory"), cogs: await balanceOfSubtype(db, actor.orgId, "cogs") };
    await receivePurchaseOrder(db, actor, { poId: po.id, lines: [{ poLineId: l.id, qty: 1, locationId: main }] });
    expect(await onHand(db, actor.orgId, id.insert)).toBe(3);
    expect(Math.round(((await balanceOfSubtype(db, actor.orgId, "inventory")) - before.inv) * 10000) / 10000).toBe(9.9999);
    expect(await balanceOfSubtype(db, actor.orgId, "accrued_purchases")).toBe(10);
    expect(Math.round(((await balanceOfSubtype(db, actor.orgId, "cogs")) - before.cogs) * 10000) / 10000).toBe(0.0001);
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(await inventoryLedgerValue(db, actor.orgId));
  });

  it("says what to buy in bars, and counts bars on order as inches", async () => {
    // 720 in on the shelf against a reorder point of 300: nothing to buy. Take the point above it.
    await db.update(items).set({ reorderPoint: 1000 }).where(eq(items.id, id.bar));
    const [short] = (await shortageReport(db, actor.orgId)).filter((r) => r.itemId === id.bar);
    // 280 in short of the point: two bars cover it. The cost is for one bar.
    expect([short.uom, short.suggestedQty, short.buyQty, short.buyUom, short.buyFactor, short.lastCost]).toEqual(["in", 280, 2, "bar", 144, 74.4]);
    const po = await createPurchaseOrder(db, actor, { vendorId: id.metal, orderDate: D, lines: [{ itemId: id.bar, qty: short.buyQty, unitCost: short.lastCost }] });
    await setPoStatus(db, actor, po.id, "sent");
    // Two bars on order are 288 in: with the shelf that is over the point.
    expect((await shortageReport(db, actor.orgId)).filter((r) => r.itemId === id.bar)).toEqual([]);
    await db.update(items).set({ reorderPoint: 1100 }).where(eq(items.id, id.bar));
    const [again] = (await shortageReport(db, actor.orgId)).filter((r) => r.itemId === id.bar);
    expect([again.onHand, again.onOrder, again.suggestedQty, again.buyQty]).toEqual([720, 288, 92, 1]);
  });
});

describe("lots: the heat number and its cert", () => {
  it("keeps a record of the lot from the first receipt, with who sent it", async () => {
    const [lot] = await db.select().from(lots).where(and(eq(lots.orgId, actor.orgId), eq(lots.itemId, id.bar)));
    expect([lot.lotNumber, Number(lot.qtyReceived), lot.vendorId, lot.receivedAt]).toEqual(["H48213", 720, id.metal, new Date().toISOString().slice(0, 10)]);
    expect(lot.receiptId).toBeTruthy();
    // The plate came in with no number: no lot record.
    expect(await db.select().from(lots).where(eq(lots.itemId, id.plate))).toEqual([]);
  });

  it("adds a second delivery of the same heat to its record and keeps the cert that came with it", async () => {
    const po = await createPurchaseOrder(db, actor, { vendorId: id.metal, orderDate: D, lines: [{ itemId: id.bar, qty: 3 }] });
    await setPoStatus(db, actor, po.id, "sent");
    const [l] = await linesOf(po.id);
    // The dock is asked before material kept by lot goes in with no number.
    expect(await linesWithoutLot(db, actor.orgId, po.id, [{ poLineId: l.id, qty: 1 }])).toEqual(["BAR"]);
    expect(await linesWithoutLot(db, actor.orgId, po.id, [{ poLineId: l.id, qty: 1, lotNumber: "H48213" }])).toEqual([]);
    expect(await linesWithoutLot(db, actor.orgId, po.id, [{ poLineId: l.id, qty: 0 }])).toEqual([]);
    await receivePurchaseOrder(db, actor, { poId: po.id, lines: [{ poLineId: l.id, qty: 1, lotNumber: " H48213 ", locationId: main, cert: { key: "local:x/mtr.pdf", size: 1200, filename: "MTR-H48213.pdf", mime: "application/pdf" } }] });
    const rows = await db.select().from(lots).where(eq(lots.itemId, id.bar));
    expect(rows.map((r) => [r.lotNumber, Number(r.qtyReceived)])).toEqual([["H48213", 864]]);
    const certs = await db.select().from(attachments).where(and(eq(attachments.entityType, "lot"), eq(attachments.entityId, rows[0].id)));
    expect(certs.map((c) => [c.filename, c.kind])).toEqual([["MTR-H48213.pdf", "cert"]]);
    // A second heat on the same line is received on its own.
    await receivePurchaseOrder(db, actor, { poId: po.id, lines: [{ poLineId: l.id, qty: 2, lotNumber: "H50077", locationId: main }] });
    expect((await db.select().from(lots).where(eq(lots.itemId, id.bar)).orderBy(asc(lots.lotNumber))).map((r) => [r.lotNumber, Number(r.qtyReceived)])).toEqual([["H48213", 864], ["H50077", 288]]);
  });
});

describe("outside processing: out and back against the job", () => {
  beforeAll(async () => {
    const [anodizer] = await db.insert(vendors).values({ orgId: actor.orgId, code: "V2", name: "Great Lakes Anodizing", termsDays: 30, leadTimeDays: 5 }).returning();
    const [cust] = await db.insert(customers).values({ orgId: actor.orgId, code: "C1", name: "Pinecrest Medical Devices", termsDays: 30, email: "buyer@pinecrest.example.com" }).returning();
    const [saw] = await db.insert(workCenters).values({ orgId: actor.orgId, code: "SAW", name: "Saw", hourlyRate: 55 }).returning();
    const [insp] = await db.insert(workCenters).values({ orgId: actor.orgId, code: "INSP", name: "Inspection", hourlyRate: 65 }).returning();
    const [emp] = await db.insert(employees).values({ orgId: actor.orgId, name: "Ken", hourlyRate: 30 }).returning();
    // A housing sawn from bar, 40 from a bar (3.6 in each), anodized outside at $2.10, then inspected.
    const [part] = await db.insert(items).values({ orgId: actor.orgId, sku: "PM-118", name: "Sensor housing", type: "make", revision: "D", salesPrice: 30 }).returning();
    const [bom] = await db.insert(bomRevisions).values({ orgId: actor.orgId, itemId: part.id, rev: "A", status: "active" }).returning();
    await db.insert(bomLines).values({ orgId: actor.orgId, bomRevisionId: bom.id, componentItemId: id.bar, qty: perFromOne(40, 144) });
    const [rt] = await db.insert(routings).values({ orgId: actor.orgId, itemId: part.id, rev: "A", status: "active" }).returning();
    await db.insert(routingOperations).values([
      { orgId: actor.orgId, routingId: rt.id, seq: 10, name: "Saw blanks", workCenterId: saw.id, setupHours: 0.25, runHoursPerUnit: 0.02 },
      { orgId: actor.orgId, routingId: rt.id, seq: 20, name: "Anodize clear", outsideVendorId: anodizer.id, outsideCostPerUnit: 2.1 },
      { orgId: actor.orgId, routingId: rt.id, seq: 30, name: "Inspect", workCenterId: insp.id, setupHours: 0.1, runHoursPerUnit: 0.01 },
    ]);
    Object.assign(id, { anodizer: anodizer.id, cust: cust.id, emp: emp.id, part: part.id });
    const order = await createOrder(db, actor, { customerId: cust.id, customerPo: "PMD-4131", orderDate: D, promisedDate: "2026-12-04", lines: [{ itemId: part.id, qty: 40, unitPrice: 30 }] });
    await confirmOrder(db, actor, order.id, { overrideCredit: true });
    const [wo] = await createWorkOrdersForOrder(db, actor, order.id);
    await releaseWorkOrder(db, actor, wo.id);
    Object.assign(id, { order: order.id, wo: wo.id });
  });
  const steps = (woId: string) => db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, woId)).orderBy(asc(workOrderOperations.seq));

  it("says 40 from a bar as inches a part", () => {
    expect(perFromOne(40, 144)).toBe(3.6);
    expect(perFromOne(16)).toBe(0.0625);
  });

  it("issues the bar by the inch from the oldest heat", async () => {
    expect(await issueAllMaterials(db, actor, id.wo, main)).toEqual([]);
    const t = await jobTrace(db, actor.orgId, id.wo);
    expect(t?.materials.map((m) => [m.sku, m.lot, m.qty, m.uom, m.vendor, m.certs.map((c) => c.filename)])).toEqual([["BAR", "H48213", 144, "in", "Lakeshore Metals", ["MTR-H48213.pdf"]]]);
    const [sawStep] = await steps(id.wo);
    await recordLabor(db, actor, { operationId: sawStep.id, employeeId: id.emp, hours: 1, qtyGood: 40, operationComplete: true });
  });

  it("sends the step out on a PO to its vendor, marked sent", async () => {
    const [, anodize] = await steps(id.wo);
    const po = await sendOutside(db, actor, { operationId: anodize.id, expectedDate: "2026-11-23", orderDate: D });
    const [l] = await linesOf(po.id);
    expect([po.status, po.workOrderId, po.vendorId, l.workOrderOperationId, Number(l.qty), Number(l.unitCost), l.description]).toEqual(["sent", id.wo, id.anodizer, anodize.id, 40, 2.1, "Anodize clear: PM-118"]);
    expect(po.notes).toBe("Anodize clear, PM-118 rev D. Certificate of conformance with the parts.");
    expect((await steps(id.wo))[1].status).toBe("in_progress");
    // One PO covers a step: a second send says which one already does.
    await expect(sendOutside(db, actor, { operationId: anodize.id })).rejects.toThrow(`${po.number} already covers Anodize clear`);
    const [sawStep] = await steps(id.wo);
    await expect(sendOutside(db, actor, { operationId: sawStep.id })).rejects.toThrow("is not a vendor's step");
    id.outPo = po.id;
    const t = await jobTrace(db, actor.orgId, id.wo);
    expect(t?.outside.map((o) => [o.poNumber, o.step, o.state, o.qty, o.back, o.dueBack])).toEqual([[po.number, "Anodize clear", "out", 40, 0, "2026-11-23"]]);
  });

  it("takes the parts back in two lots: the step is reported, the cost is on the job and the cert is kept", async () => {
    const [l] = await linesOf(id.outPo);
    const wip = await balanceOfSubtype(db, actor.orgId, "wip");
    const first = await receivePurchaseOrder(db, actor, { poId: id.outPo, lines: [{ poLineId: l.id, qty: 25, locationId: main, lotNumber: "ignored", cert: { key: "local:x/coc.pdf", size: 900, filename: "GLA-CofC-7741.pdf", mime: "application/pdf" } }] });
    expect(first.outside).toBe(true);
    let [, anodize] = await steps(id.wo);
    expect([anodize.status, Number(anodize.qtyComplete)]).toEqual(["in_progress", 25]);
    let [wo] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo));
    expect(Number(wo.outsideCost)).toBe(52.5);
    expect(Math.round(((await balanceOfSubtype(db, actor.orgId, "wip")) - wip) * 100) / 100).toBe(52.5);
    // Nothing went on the shelf, and no lot was made of parts that only passed through.
    expect(await onHand(db, actor.orgId, id.part)).toBe(0);
    expect(await db.select().from(lots).where(eq(lots.itemId, id.part))).toEqual([]);
    expect((await jobTrace(db, actor.orgId, id.wo))?.outside[0]).toMatchObject({ state: "partly back", back: 25, certs: [{ filename: "GLA-CofC-7741.pdf" }] });
    await receivePurchaseOrder(db, actor, { poId: id.outPo, lines: [{ poLineId: l.id, qty: 15, locationId: main }] });
    [, anodize] = await steps(id.wo);
    expect([anodize.status, Number(anodize.qtyComplete)]).toEqual(["complete", 40]);
    [wo] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo));
    expect(Number(wo.outsideCost)).toBe(84);
    const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id.outPo));
    expect(po.status).toBe("received");
    expect((await jobTrace(db, actor.orgId, id.wo))?.outside[0]).toMatchObject({ state: "back", back: 40, cost: 84 });
  });

  it("ties a PO raised by hand for a job to its vendor step, and keeps the tie through an edit", async () => {
    const wo2 = await createWorkOrder(db, actor, { itemId: id.part, qty: 10, dueDate: "2026-12-11" });
    await releaseWorkOrder(db, actor, wo2.id);
    const [, anodize] = await steps(wo2.id);
    const po = await createPurchaseOrder(db, actor, { vendorId: id.anodizer, orderDate: D, workOrderId: wo2.id, lines: [{ itemId: id.part, description: "Anodize clear: PM-118", qty: 10, unitCost: 2.1 }, { description: "Rack charge", qty: 1, unitCost: 20 }] });
    const first = await linesOf(po.id);
    expect(first.map((x) => x.workOrderOperationId)).toEqual([anodize.id, null]);
    let [l] = first;
    // A draft is not out yet.
    expect((await steps(wo2.id))[1].status).toBe("pending");
    await updatePurchaseOrder(db, actor, po.id, { vendorId: id.anodizer, orderDate: D, lines: [{ itemId: id.part, description: "Anodize clear: PM-118", qty: 8, unitCost: 2.1 }] });
    [l] = await linesOf(po.id);
    expect([l.workOrderOperationId, Number(l.qty)]).toEqual([anodize.id, 8]);
    // A second PO for the same job and vendor finds the step taken.
    const extra = await createPurchaseOrder(db, actor, { vendorId: id.anodizer, orderDate: D, workOrderId: wo2.id, lines: [{ itemId: id.part, description: "Strip and redo", qty: 2, unitCost: 0 }] });
    expect((await linesOf(extra.id))[0].workOrderOperationId).toBeNull();
    await setPoStatus(db, actor, po.id, "sent");
    expect((await steps(wo2.id))[1].status).toBe("in_progress");
    expect((await db.select().from(workOrders).where(eq(workOrders.id, wo2.id)))[0].status).toBe("in_progress");
    id.wo2 = wo2.id;
    id.outPo2 = po.id;
  });
});

describe("the paperwork behind a shipment", () => {
  let shipmentId = "";
  beforeAll(async () => {
    const [first] = await db.insert(inspectionPlans).values({ orgId: actor.orgId, name: "First article", stage: "in_process", sampleSize: 1, checklist: [{ name: "Critical dimensions per drawing", type: "measurement" }, { name: "Surface finish", type: "visual" }] }).returning();
    const [final] = await db.insert(inspectionPlans).values({ orgId: actor.orgId, name: "Final inspection", stage: "final", sampleSize: 1, checklist: [{ name: "Dimensions per drawing", type: "measurement" }] }).returning();
    await db.insert(inspections).values([
      { orgId: actor.orgId, planId: first.id, stage: "in_process", refType: "wo", refId: id.wo, itemId: id.part, qtyInspected: 1, result: "pass", measurements: [{ name: "Critical dimensions per drawing", value: 1.4995, pass: true }, { name: "Surface finish", pass: true }], inspectedBy: actor.userId, inspectedAt: new Date("2026-11-18T10:00:00Z") },
      { orgId: actor.orgId, planId: final.id, stage: "final", refType: "wo", refId: id.wo, itemId: id.part, qtyInspected: 5, result: "pass", measurements: [{ name: "Dimensions per drawing", value: "In tolerance", pass: true }], inspectedBy: actor.userId, inspectedAt: new Date("2026-11-25T11:00:00Z") },
    ]);
    const [, , inspect] = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, id.wo)).orderBy(asc(workOrderOperations.seq));
    await recordLabor(db, actor, { operationId: inspect.id, employeeId: id.emp, hours: 0.5, qtyGood: 40, operationComplete: true });
    await completeWorkOrder(db, actor, { workOrderId: id.wo, qtyGood: 40, qtyScrap: 0, locationId: main, overheadPct: 0 });
    const sh = await shipOrderInFull(db, actor, id.order, main, { carrier: "UPS Ground", tracking: "1Z999" });
    shipmentId = sh.id;
  });

  it("follows a shipment back to the heat and its mill cert, the vendor's cert and the inspections", async () => {
    const p = await shipmentPaperwork(db, actor.orgId, shipmentId);
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo));
    // The finished lot is the job's number: that is how the shipment names the job.
    expect(p?.lines.map((l) => [l.sku, l.qty, l.lots, l.jobs.map((j) => j.number)])).toEqual([["PM-118", 40, [wo.number], [wo.number]]]);
    expect(p?.mill.map((f) => [f.filename, f.sku, f.lot])).toEqual([["MTR-H48213.pdf", "BAR", "H48213"]]);
    expect(p?.vendor.map((f) => [f.filename, f.vendor, f.step])).toEqual([["GLA-CofC-7741.pdf", "Great Lakes Anodizing", "Anodize clear"]]);
    expect(p?.inspections.map((i) => [i.plan, i.stage, i.result, i.job, i.qtyInspected])).toEqual([["First article", "in_process", "pass", wo.number, 1], ["Final inspection", "final", "pass", wo.number, 5]]);
    expect(p?.missing).toEqual([]);
  });

  it("says what an auditor would ask for and is not on file", async () => {
    // A second order, made from the heat with no cert, anodized with no cert back, shipped with no final inspection.
    const order = await createOrder(db, actor, { customerId: id.cust, orderDate: D, lines: [{ itemId: id.part, qty: 8, unitPrice: 30 }] });
    await confirmOrder(db, actor, order.id, { overrideCredit: true });
    await db.update(workOrders).set({ salesOrderLineId: (await db.query.salesOrderLines.findFirst({ where: (t, { eq }) => eq(t.orderId, order.id) }))!.id }).where(eq(workOrders.id, id.wo2));
    await issueMaterial(db, actor, { workOrderId: id.wo2, itemId: id.bar, qty: 28.8, locationId: main, lotNumber: "H50077" });
    const [l] = await linesOf(id.outPo2);
    await receivePurchaseOrder(db, actor, { poId: id.outPo2, lines: [{ poLineId: l.id, qty: 8, locationId: main }] });
    const [wo2] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo2));
    await completeWorkOrder(db, actor, { workOrderId: id.wo2, qtyGood: 8, qtyScrap: 2, locationId: main, overheadPct: 0 });
    const sh = await shipOrderInFull(db, actor, order.id, main, {});
    const p = await shipmentPaperwork(db, actor.orgId, sh.id);
    expect(p?.lines[0].jobs.map((j) => j.number)).toEqual([wo2.number]);
    expect(p?.mill).toEqual([]);
    expect(p?.missing).toEqual([
      `No mill cert on file for BAR heat H50077 (${wo2.number}).`,
      `No cert from Great Lakes Anodizing for Anodize clear (${(await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id.outPo2)))[0].number}, ${wo2.number}).`,
      `No final inspection recorded for ${wo2.number} (PM-118).`,
    ]);
  });

  it("tells where a heat went: the jobs, and the shipments through them", async () => {
    const [found] = await listLots(db, actor.orgId, "h48");
    expect([found.lot.lotNumber, found.sku, found.vendor, found.certs, found.onHand]).toEqual(["H48213", "BAR", "Lakeshore Metals", 1, 720]);
    // Two heats came from vendors, one of them with no cert; the jobs' own lots are listed apart.
    expect(await lotCounts(db, actor.orgId)).toEqual({ vendors: 2, customers: 0, here: 2, noCert: 1 });
    expect((await listLots(db, actor.orgId, undefined, 50, "vendors")).map((r) => r.lot.lotNumber).sort()).toEqual(["H48213", "H50077"]);
    expect((await listLots(db, actor.orgId, undefined, 50, "here")).every((r) => !r.vendor)).toBe(true);
    const s = await lotStory(db, actor.orgId, found.lot.id);
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo));
    expect(s?.jobs.map((j) => [j.number, j.sku, j.qty])).toEqual([[wo.number, "PM-118", 144]]);
    expect(s?.shipments.map((x) => [x.customer, x.sku, x.via])).toEqual([["Pinecrest Medical Devices", "PM-118", wo.number]]);
    expect(s?.onHand).toEqual([{ location: "MAIN", qty: 720 }]);
    expect(s?.receipt?.poNumber).toBe("PO-00001");
    // The finished lot knows the job that made it.
    const [made] = await listLots(db, actor.orgId, wo.number);
    expect((await lotStory(db, actor.orgId, made.lot.id))?.madeOn?.number).toBe(wo.number);
  });

  it("makes a link that opens this shipment's paperwork and nothing else", async () => {
    const token = paperworkToken(actor.orgId, shipmentId);
    expect(parsePaperworkToken(token)).toEqual({ orgId: actor.orgId, shipmentId });
    expect(parsePaperworkToken(`${token.slice(0, -2)}xx`)).toBeNull();
    // A document link is not a paperwork link, nor the other way round.
    expect(parseDocumentToken(token)).toBeNull();
    expect(parsePaperworkToken(documentToken(actor.orgId, "order", id.order))).toBeNull();
  });

  it("reads the same paperwork under the fence, where a customer's link is served from", async () => {
    // Who inspected is a person, not a company's row: under the fence the read goes without it.
    await expect(fenced(db, actor.orgId, (tx) => shipmentPaperwork(tx, actor.orgId, shipmentId))).rejects.toThrow();
    const p = await fenced(db, actor.orgId, (tx) => shipmentPaperwork(tx, actor.orgId, shipmentId, { people: false }));
    expect(p?.mill.map((f) => f.filename)).toEqual(["MTR-H48213.pdf"]);
    expect(p?.vendor.map((f) => f.filename)).toEqual(["GLA-CofC-7741.pdf"]);
    expect(p?.inspections.map((i) => [i.plan, i.by])).toEqual([["First article", null], ["Final inspection", null]]);
    // Fenced to another company, the shipment is not there at all.
    const [other] = await db.insert(orgs).values({ name: "Other Shop", slug: "other" }).returning();
    expect(await fenced(db, other.id, (tx) => shipmentPaperwork(tx, actor.orgId, shipmentId, { people: false }))).toBeNull();
  });

  it("emails the certificate with a count of the records behind it", async () => {
    const draft = await composePaperworkEmail(db, actor.orgId, shipmentId);
    expect(draft.to).toBe("buyer@pinecrest.example.com");
    expect(draft.subject).toMatch(/^Certificate and records for SO-\d+ \(your PO PMD-4131\) from Bar Shop$/);
    expect(draft.text).toContain("with the records behind it: 1 material cert, 1 process cert and 2 inspection reports.");
    expect(draft.text).toContain("Shipped ");
    expect(draft.text).toContain("by UPS Ground, tracking 1Z999.");
    expect(draft.text).toContain(`/d/${paperworkToken(actor.orgId, shipmentId)}`);
    const sent: { to: string[]; subject: string }[] = [];
    const res = await sendPaperwork(db, actor, shipmentId, {}, async (m) => {
      sent.push({ to: m.to, subject: m.subject });
      return { id: "msg_1" };
    });
    expect(res.sent).toBe(true);
    expect(sent).toEqual([{ to: ["buyer@pinecrest.example.com"], subject: draft.subject }]);
    const [row] = await db.select().from(messages).where(and(eq(messages.entityType, "shipment"), eq(messages.entityId, shipmentId)));
    expect([row.kind, row.status]).toEqual(["paperwork", "sent"]);
  });

  it("keeps the stock ledger and the inventory account tied through all of it", async () => {
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(await inventoryLedgerValue(db, actor.orgId));
    expect(await balanceOfSubtype(db, actor.orgId, "accrued_purchases")).toBeGreaterThan(0);
  });
});

describe("merging two parts that are the same bar", () => {
  it("keeps one lot record for a heat both had, with both certs and what came in under each", async () => {
    const [twin] = await db.insert(items).values({ orgId: actor.orgId, sku: "BAR-DUP", name: "6061 round bar 1.5 in (duplicate)", type: "buy", uom: "in", purchaseUom: "bar", purchaseFactor: 144, trackLots: true }).returning();
    const po = await createPurchaseOrder(db, actor, { vendorId: id.metal, orderDate: D, lines: [{ itemId: twin.id, qty: 2, unitCost: 74.4 }] });
    await setPoStatus(db, actor, po.id, "sent");
    const [l] = await linesOf(po.id);
    await receivePurchaseOrder(db, actor, { poId: po.id, lines: [{ poLineId: l.id, qty: 1, lotNumber: "H48213", locationId: main, cert: { key: "local:x/dup.pdf", size: 10, filename: "MTR-H48213-b.pdf", mime: "application/pdf" } }] });
    await receivePurchaseOrder(db, actor, { poId: po.id, lines: [{ poLineId: l.id, qty: 1, lotNumber: "H60001", locationId: main }] });
    const before = (await db.select().from(lots).where(and(eq(lots.itemId, id.bar), eq(lots.lotNumber, "H48213"))))[0];
    await mergeRecords(db, actor, "item", id.bar, twin.id);
    const after = await db.select().from(lots).where(eq(lots.itemId, id.bar)).orderBy(asc(lots.lotNumber));
    expect(after.map((r) => r.lotNumber)).toEqual(["H48213", "H50077", "H60001"]);
    expect(Number(after[0].qtyReceived)).toBe(Number(before.qtyReceived) + 144);
    const certs = await db.select().from(attachments).where(and(eq(attachments.entityType, "lot"), eq(attachments.entityId, after[0].id)));
    expect(certs.map((c) => c.filename).sort()).toEqual(["MTR-H48213-b.pdf", "MTR-H48213.pdf"]);
    expect(await db.select().from(lots).where(eq(lots.itemId, twin.id))).toEqual([]);
    // The heat's stock is one heat's stock now.
    expect((await listLots(db, actor.orgId, "H48213"))[0].onHand).toBe(720 + 144);
  });
});
