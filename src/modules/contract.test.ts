import { beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { bomLines, bomRevisions, customerParts, customers, inventoryTransactions, items, journalEntries, journalLines, locations, orgs, routingOperations, routings, salesOrderLines, serials, users, vendorItems, vendors, workCenters, workOrderMaterials, workOrders } from "@/lib/db/schema";
import { balanceOfSubtype, seedBooks } from "@/modules/books/service";
import { inventoryLedgerValue, moveStock, onHand, stockSummary } from "@/modules/inventory/service";
import { createPurchaseOrder, shortageReport } from "@/modules/purchasing/service";
import { confirmOrder, createOrder } from "@/modules/sales/service";
import { completeWorkOrder, createWorkOrder, releaseWorkOrder } from "@/modules/production/service";
import { createShipment, deleteDraftShipment, shipShipment } from "@/modules/shipping/service";
import { rollUpCost } from "@/modules/items/service";
import { materialsPlan, sourceWords } from "@/modules/production/materials";
import { jobTrace, listLots, lotCounts, lotStory, shipmentPaperwork } from "@/modules/trace/service";
import { fenced } from "@/lib/db/fence";
import { mergeRecords } from "@/modules/parties/dedupe";
import { pickItems, pickLocations } from "@/lib/pick";
import { homeLocation, stockLocations } from "@/modules/frontline/work";
import { parseSpreadsheet, type Sheet } from "@/modules/importer/parse";
import { heldForCustomers, receiveFromCustomer, returnToCustomer } from "@/modules/contract/supplied";
import { clearToBuild, kitFor, pickKit, waitingOnCustomers } from "@/modules/contract/kits";
import { listSerials, nextSerial, parseSerials, serialCounts, serialRun, serialWords, serialsOfJob, serialsOnShelf, splitSerial } from "@/modules/contract/serials";
import { bomColumns, currentBomLines, diffBom, isBomHeader, matchBomRows, nextRev, readBomRows, saveBomRevision } from "@/modules/contract/bom-import";
import { sampleBomSheet } from "@/modules/contract/sample-bom";

let db: Db;
let actor: { orgId: string; userId: string };
let main: string;
let binA: string;
const id: Record<string, string> = {};
const D = "2026-11-16";

beforeAll(async () => {
  db = await createTestDb();
  const [org] = await db.insert(orgs).values({ name: "Contract Shop", slug: "contract" }).returning();
  const [user] = await db.insert(users).values({ email: "o@contract.test", name: "Owner", passwordHash: "x" }).returning();
  actor = { orgId: org.id, userId: user.id };
  await seedBooks(db, org.id, 2026);
  const [loc] = await db.insert(locations).values({ orgId: org.id, code: "MAIN", name: "Main stock" }).returning();
  const [bin] = await db.insert(locations).values({ orgId: org.id, code: "BIN-A", name: "Customer parts", type: "customer" }).returning();
  main = loc.id;
  binA = bin.id;
  const [vend] = await db.insert(vendors).values({ orgId: org.id, code: "V1", name: "Coastal Plastics", termsDays: 30, leadTimeDays: 5 }).returning();
  const [helix] = await db.insert(customers).values({ orgId: org.id, code: "C1", name: "Helix Medical Devices", termsDays: 30 }).returning();
  const [orion] = await db.insert(customers).values({ orgId: org.id, code: "C2", name: "Orion Defense Systems", termsDays: 30 }).returning();
  const [asm] = await db.insert(workCenters).values({ orgId: org.id, code: "ASM", name: "Assembly", hourlyRate: 40, capacityHoursPerDay: 8 }).returning();
  const [encl] = await db.insert(items).values({ orgId: org.id, sku: "ENCL", name: "Enclosure", type: "buy", uom: "ea", standardCost: 7.7, preferredVendorId: vend.id, reorderPoint: 5, reorderQty: 20 }).returning();
  const [screw] = await db.insert(items).values({ orgId: org.id, sku: "SCREW", name: "Screw M4", type: "buy", uom: "ea", standardCost: 0.08 }).returning();
  // The customer's own parts: a board, and a display kept by lot in its own bin.
  const [pcba] = await db.insert(items).values({ orgId: org.id, sku: "HX-PCBA", name: "Controller board", type: "buy", uom: "ea", ownerCustomerId: helix.id }).returning();
  const [disp] = await db.insert(items).values({ orgId: org.id, sku: "HX-DISP", name: "Display module", type: "buy", uom: "ea", ownerCustomerId: helix.id, trackLots: true, defaultLocationId: bin.id }).returning();
  const [ctrl] = await db.insert(items).values({ orgId: org.id, sku: "PUMP-CTRL", name: "Pump controller", type: "make", uom: "ea", salesPrice: 60, trackSerials: true, trackLots: true }).returning();
  const [rev] = await db.insert(bomRevisions).values({ orgId: org.id, itemId: ctrl.id, rev: "A", status: "active" }).returning();
  await db.insert(bomLines).values([
    { orgId: org.id, bomRevisionId: rev.id, componentItemId: encl.id, qty: 1, position: 10 },
    { orgId: org.id, bomRevisionId: rev.id, componentItemId: screw.id, qty: 4, position: 20, scrapPct: 0 },
    { orgId: org.id, bomRevisionId: rev.id, componentItemId: pcba.id, qty: 1, position: 30 },
    { orgId: org.id, bomRevisionId: rev.id, componentItemId: disp.id, qty: 1, position: 40 },
  ]);
  const [rt] = await db.insert(routings).values({ orgId: org.id, itemId: ctrl.id, rev: "A", status: "active" }).returning();
  await db.insert(routingOperations).values([{ orgId: org.id, routingId: rt.id, seq: 10, name: "Assemble", workCenterId: asm.id, setupHours: 0, runHoursPerUnit: 0.25 }]);
  Object.assign(id, { vend: vend.id, helix: helix.id, orion: orion.id, encl: encl.id, screw: screw.id, pcba: pcba.id, disp: disp.id, ctrl: ctrl.id, revA: rev.id });
  // Bought stock on the shelf, on the books: 30 enclosures and 200 screws.
  await moveStock(db, { orgId: org.id, userId: user.id, itemId: encl.id, locationId: main, qty: 30, unitCost: 7.7, type: "receipt", refType: "opening", date: D, glEvent: "inventory.opening" });
  await moveStock(db, { orgId: org.id, userId: user.id, itemId: screw.id, locationId: main, qty: 200, unitCost: 0.08, type: "receipt", refType: "opening", date: D, glEvent: "inventory.opening" });
});

const entries = async () => (await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(journalEntries).where(eq(journalEntries.orgId, actor.orgId)))[0].n;
const materialsOf = (woId: string) => db.select({ m: workOrderMaterials, sku: items.sku }).from(workOrderMaterials).innerJoin(items, eq(items.id, workOrderMaterials.itemId)).where(eq(workOrderMaterials.workOrderId, woId)).orderBy(asc(items.sku));
const lotOnHand = async (itemId: string, lot: string | null) =>
  (await db.select({ q: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) }).from(inventoryTransactions).where(and(eq(inventoryTransactions.itemId, itemId), lot === null ? sql`${inventoryTransactions.lotNumber} is null` : eq(inventoryTransactions.lotNumber, lot))))[0].q;

describe("parts a customer supplies", () => {
  it("come in counted and stay off the books", async () => {
    const before = { entries: await entries(), inv: await balanceOfSubtype(db, actor.orgId, "inventory"), shelf: await inventoryLedgerValue(db, actor.orgId) };
    // 30 x $7.70 + 200 x $0.08 = $247.00 of the shop's own stock, and that is all the books hold.
    expect(before.shelf).toBe(247);
    expect(before.inv).toBe(247);
    const r = await receiveFromCustomer(db, actor, { itemId: id.pcba, qty: 20, locationId: main, reference: "HX packing list 8841", date: D });
    expect([r.sku, r.customer, r.qty]).toEqual(["HX-PCBA", "Helix Medical Devices", 20]);
    await receiveFromCustomer(db, actor, { itemId: id.disp, qty: 12, locationId: binA, lotNumber: "HXD-2291" });
    expect(await onHand(db, actor.orgId, id.pcba)).toBe(20);
    expect(await onHand(db, actor.orgId, id.disp)).toBe(12);
    // Nothing was posted, the shelf is worth what it was, and the parts carry no cost.
    expect(await entries()).toBe(before.entries);
    expect(await inventoryLedgerValue(db, actor.orgId)).toBe(247);
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(247);
    const [board] = await db.select().from(items).where(eq(items.id, id.pcba));
    expect([Number(board.avgCost), Number(board.lastCost), Number(board.standardCost)]).toEqual([0, 0, 0]);
    const [txn] = await db.select().from(inventoryTransactions).where(eq(inventoryTransactions.itemId, id.pcba));
    expect([txn.type, txn.refType, txn.refId, Number(txn.unitCost), txn.journalEntryId, txn.memo]).toEqual(["receipt", "customer", id.helix, 0, null, "From Helix Medical Devices · HX packing list 8841"]);
    const summary = await stockSummary(db, actor.orgId);
    expect(summary.filter((s) => s.sku.startsWith("HX-")).map((s) => [s.sku, s.onHand, s.value])).toEqual([["HX-DISP", 12, 0], ["HX-PCBA", 20, 0]]);
  });

  it("keeps a cost out even when one is given, and a ledger event out even when one is named", async () => {
    const before = await entries();
    await moveStock(db, { orgId: actor.orgId, userId: actor.userId, itemId: id.pcba, locationId: main, qty: 5, unitCost: 42, type: "adjust", glEvent: "inventory.adjust_up" });
    const [board] = await db.select().from(items).where(eq(items.id, id.pcba));
    expect([Number(board.avgCost), await entries() - before, await onHand(db, actor.orgId, id.pcba)]).toEqual([0, 0, 25]);
    await moveStock(db, { orgId: actor.orgId, userId: actor.userId, itemId: id.pcba, locationId: main, qty: -5, type: "adjust", glEvent: "inventory.adjust_down" });
    expect([await entries() - before, await onHand(db, actor.orgId, id.pcba)]).toEqual([0, 20]);
    // More than is there still does not leave.
    await expect(moveStock(db, { orgId: actor.orgId, itemId: id.pcba, locationId: main, qty: -21, type: "issue" })).rejects.toThrow(/Only 20 ea of HX-PCBA/);
  });

  it("are kept in a place that is offered last and never taken for the shop's own", async () => {
    // BIN-A is kept for customers' parts. Its code sorts before MAIN, and it still comes last wherever a place is offered.
    expect((await pickLocations(db, actor.orgId)).map((l) => l.code)).toEqual(["MAIN", "BIN-A"]);
    expect((await stockLocations(db, actor.orgId)).map((l) => l.code)).toEqual(["MAIN", "BIN-A"]);
    // Where stock comes from and goes to when nobody says is the shop's own shelf.
    expect(await homeLocation(db, actor.orgId, null)).toBe(main);
  });

  it("are never bought, sold or suggested", async () => {
    await expect(createPurchaseOrder(db, actor, { vendorId: id.vend, orderDate: D, lines: [{ itemId: id.pcba, qty: 10, unitCost: 5 }] })).rejects.toThrow(/HX-PCBA is supplied by the customer/);
    await expect(createOrder(db, actor, { customerId: id.helix, orderDate: D, lines: [{ itemId: id.disp, qty: 1, unitPrice: 10 }] })).rejects.toThrow(/HX-DISP is a part a customer supplies/);
    // Only the shop's own parts are offered where something is bought, sold or priced.
    expect((await pickItems(db, actor.orgId, { own: true })).map((i) => i.sku)).toEqual(["ENCL", "PUMP-CTRL", "SCREW"]);
    expect((await pickItems(db, actor.orgId)).map((i) => i.sku)).toEqual(["ENCL", "HX-DISP", "HX-PCBA", "PUMP-CTRL", "SCREW"]);
    await expect(receiveFromCustomer(db, actor, { itemId: id.encl, qty: 1, locationId: main })).rejects.toThrow(/ENCL is not a part a customer supplies/);
  });

  it("cost nothing in what the assembly costs", async () => {
    // One enclosure and four screws: $7.70 + 4 x $0.08 = $8.02 of material. The board and the display are the customer's.
    // A quarter of an hour at $40 is $10.00 of labour.
    const c = await rollUpCost(db, actor.orgId, id.ctrl, { overheadPct: 0 });
    expect([c.material, c.labor, c.total]).toEqual([8.02, 10, 18.02]);
  });

  it("are chased, not bought, when a job is short of them", async () => {
    // 15 controllers want 15 displays; 12 are here.
    const wo = await createWorkOrder(db, actor, { itemId: id.ctrl, qty: 15, dueDate: "2026-11-30" });
    id.woShort = wo.id;
    const plan = await materialsPlan(db, actor.orgId, { today: D });
    const jm = plan.jobs.get(wo.id)!;
    expect(jm.clear).toBe(false);
    const need = jm.needs.find((n) => n.sku === "HX-DISP")!;
    expect([need.need, need.fromShelf, need.short, need.suppliedBy, need.coming.map((c) => [c.by, c.ref, c.qty])]).toEqual([15, 12, 3, "Helix Medical Devices", [["customer", "Helix Medical Devices", 3]]]);
    expect(sourceWords(need)).toBe("to come from Helix Medical Devices");
    // What to buy leaves it alone, however short.
    expect((await shortageReport(db, actor.orgId)).map((s) => s.sku)).not.toContain("HX-DISP");
    const waiting = await waitingOnCustomers(db, actor.orgId, { today: D });
    expect(waiting.map((w) => [w.sku, w.customer, w.short, w.jobs.map((j) => j.number)])).toEqual([["HX-DISP", "Helix Medical Devices", 3, [wo.number]]]);
    const held = await heldForCustomers(db, actor.orgId, id.helix);
    expect(held.map((h) => [h.sku, h.onHand, h.needed, h.short])).toEqual([["HX-DISP", 12, 15, 3], ["HX-PCBA", 20, 15, 0]]);
    expect(await heldForCustomers(db, actor.orgId, id.orion)).toEqual([]);
    await db.update(workOrders).set({ status: "cancelled" }).where(eq(workOrders.id, wo.id));
  });

  it("go back to the customer without a posting, and the lot says so", async () => {
    const before = await entries();
    const r = await returnToCustomer(db, actor, { itemId: id.disp, qty: 2, locationId: binA, lotNumber: "HXD-2291", reference: "RMA 17" });
    expect([r.qty, r.customer]).toEqual([2, "Helix Medical Devices"]);
    expect([await onHand(db, actor.orgId, id.disp), await entries() - before]).toEqual([10, 0]);
    const lots = await listLots(db, actor.orgId, undefined, 50, "customers");
    expect(lots.map((l) => [l.lot.lotNumber, l.sku, l.customer, l.vendor, l.onHand])).toEqual([["HXD-2291", "HX-DISP", "Helix Medical Devices", null, 10]]);
    expect((await listLots(db, actor.orgId, undefined, 50, "here")).map((l) => l.sku)).not.toContain("HX-DISP");
    expect(await lotCounts(db, actor.orgId)).toMatchObject({ customers: 1, vendors: 0 });
    const story = await lotStory(db, actor.orgId, lots[0].lot.id);
    expect(story?.customer).toEqual({ id: id.helix, name: "Helix Medical Devices" });
    expect(story?.other).toEqual([{ type: "returned to the customer", qty: -2 }]);
    await receiveFromCustomer(db, actor, { itemId: id.disp, qty: 2, locationId: binA, lotNumber: "HXD-2291" });
  });

  it("stay apart from the shop's own parts when records are merged", async () => {
    const [own] = await db.insert(items).values({ orgId: actor.orgId, sku: "DISP-OWN", name: "Display module", type: "buy", uom: "ea", standardCost: 30 }).returning();
    await expect(mergeRecords(db, actor, "item", own.id, id.disp)).rejects.toThrow(/a part a customer supplies and the other is not/);
    await db.delete(items).where(eq(items.id, own.id));
    // Two customer records for the same customer: the parts they own follow the one that is kept.
    const [dupe] = await db.insert(customers).values({ orgId: actor.orgId, code: "C9", name: "Helix Medical", termsDays: 30 }).returning();
    const [part] = await db.insert(items).values({ orgId: actor.orgId, sku: "HX-CABLE", name: "Cable", type: "buy", uom: "ea", ownerCustomerId: dupe.id }).returning();
    await db.insert(customerParts).values({ orgId: actor.orgId, customerId: dupe.id, itemId: id.encl, partNumber: "HX-900" });
    await db.insert(customerParts).values({ orgId: actor.orgId, customerId: id.helix, itemId: id.encl, partNumber: "HX-900" });
    await mergeRecords(db, actor, "customer", id.helix, dupe.id);
    const [moved] = await db.select().from(items).where(eq(items.id, part.id));
    expect(moved.ownerCustomerId).toBe(id.helix);
    expect((await db.select().from(customerParts).where(eq(customerParts.partNumber, "HX-900"))).map((c) => c.customerId)).toEqual([id.helix]);
    await db.delete(items).where(eq(items.id, part.id));
    await db.delete(customerParts).where(eq(customerParts.partNumber, "HX-900"));
  });
});

describe("clear to build, and kits picked to the job", () => {
  it("hands the shelf to the job due first", async () => {
    // 12 displays here. Ten controllers due the 20th take ten; four more due the 27th find two.
    const first = await createWorkOrder(db, actor, { itemId: id.ctrl, qty: 10, dueDate: "2026-11-20" });
    const second = await createWorkOrder(db, actor, { itemId: id.ctrl, qty: 4, dueDate: "2026-11-27" });
    Object.assign(id, { wo1: first.id, wo2: second.id });
    const { rows } = await clearToBuild(db, actor.orgId, { today: D });
    expect(rows.map((r) => [r.number, r.clear, r.kit, r.waiting.map((w) => `${w.sku} ${w.short} ${w.words}`)])).toEqual([
      [first.number, true, "none", []],
      [second.number, false, "none", ["HX-DISP 2 to come from Helix Medical Devices"]],
    ]);
    expect(rows[1].readyOn).toBe("2026-11-23");
  });

  it("lists a kit by where each part is, its own place and oldest lot first", async () => {
    // A second lot of displays, and a few left in MAIN by mistake.
    await receiveFromCustomer(db, actor, { itemId: id.disp, qty: 3, locationId: main, lotNumber: "HXD-2305" });
    const kit = (await kitFor(db, actor.orgId, id.wo1, { today: D }))!;
    expect([kit.number.startsWith("WO-"), kit.state, kit.qty]).toEqual([true, "none", 10]);
    const disp = kit.lines.find((l) => l.sku === "HX-DISP")!;
    // Its own bin first (BIN-A, lot HXD-2291), then the three in MAIN.
    expect(disp.places.map((p) => [p.code, p.lot, p.qty, p.pick])).toEqual([["BIN-A", "HXD-2291", 12, 10], ["MAIN", "HXD-2305", 3, 0]]);
    expect([disp.need, disp.onShelf, disp.short, disp.suppliedBy, disp.coming]).toEqual([10, 15, 0, "Helix Medical Devices", null]);
    const screw = kit.lines.find((l) => l.sku === "SCREW")!;
    expect([screw.need, screw.places.map((p) => [p.code, p.lot, p.pick]), screw.suppliedBy]).toEqual([40, [["MAIN", null, 40]], null]);
    // The second job: the shelf holds 15, but the first job is counting on 10 of them.
    const later = (await kitFor(db, actor.orgId, id.wo2, { today: D }))!;
    const d2 = later.lines.find((l) => l.sku === "HX-DISP")!;
    expect([d2.need, d2.onShelf, d2.short, d2.kept, d2.places.map((p) => p.pick)]).toEqual([4, 15, 0, 0, [4, 0]]);
    await returnToCustomer(db, actor, { itemId: id.disp, qty: 3, locationId: main, lotNumber: "HXD-2305" });
    // With the three gone, twelve are here: ten of them for the first job, so two are offered and two are short.
    const d3 = (await kitFor(db, actor.orgId, id.wo2, { today: D }))!.lines.find((l) => l.sku === "HX-DISP")!;
    expect([d3.onShelf, d3.places.map((p) => p.pick), d3.short, d3.kept, d3.coming?.words]).toEqual([12, [2], 2, 10, "to come from Helix Medical Devices"]);
  });

  it("refuses a pick the shelf or the job does not bear, and moves nothing", async () => {
    const before = await onHand(db, actor.orgId, id.screw);
    await expect(pickKit(db, actor, id.wo1, [{ itemId: id.screw, locationId: main, qty: 40 }, { itemId: id.disp, locationId: binA, lotNumber: "HXD-2291", qty: 13 }])).rejects.toThrow(/HX-DISP: only 12 ea of lot HXD-2291 there, 13 picked/);
    await expect(pickKit(db, actor, id.wo1, [{ itemId: id.screw, locationId: main, qty: 41 }])).rejects.toThrow(/SCREW: the job needs 40 ea more, 41 picked/);
    await expect(pickKit(db, actor, id.wo1, [{ itemId: id.screw, locationId: main, qty: 0 }])).rejects.toThrow(/Nothing was picked/);
    expect(await onHand(db, actor.orgId, id.screw)).toBe(before);
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo1));
    expect(wo.status).toBe("planned");
  });

  it("issues what was pulled, from the place and lot it was pulled from", async () => {
    const posted = await entries();
    const part = await pickKit(db, actor, id.wo1, [
      { itemId: id.encl, locationId: main, qty: 10 },
      { itemId: id.screw, locationId: main, qty: 40 },
      { itemId: id.disp, locationId: binA, lotNumber: "HXD-2291", qty: 10 },
    ]);
    // The boards were not pulled yet.
    expect([part.picked, part.state, part.open.map((o) => [o.sku, o.need])]).toEqual([3, "part", [["HX-PCBA", 10]]]);
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo1));
    // Pulling its kit put the job on the floor. Its material cost is the shop's own parts: 10 x $7.70 + 40 x $0.08 = $80.20.
    expect([wo.status, Number(wo.materialCost)]).toEqual(["in_progress", 80.2]);
    // Two postings, one for each bought part; the display moved without one.
    expect(await entries() - posted).toBe(2);
    expect(await lotOnHand(id.disp, "HXD-2291")).toBe(2);
    const done = await pickKit(db, actor, id.wo1, [{ itemId: id.pcba, locationId: main, qty: 10 }]);
    expect([done.state, done.open]).toEqual(["picked", []]);
    expect(await entries() - posted).toBe(2);
    expect((await materialsOf(id.wo1)).map((m) => [m.sku, Number(m.m.qtyIssued)])).toEqual([["ENCL", 10], ["HX-DISP", 10], ["HX-PCBA", 10], ["SCREW", 40]]);
    const { rows } = await clearToBuild(db, actor.orgId, { today: D });
    expect(rows.map((r) => [r.kit, r.clear])).toEqual([["picked", true], ["none", false]]);
    // The job's record says whose the parts were, and the lot of display it took.
    const t = (await jobTrace(db, actor.orgId, id.wo1))!;
    expect(t.materials.map((m) => [m.sku, m.lot, m.qty, m.suppliedBy])).toEqual([["ENCL", null, 10, null], ["HX-DISP", "HXD-2291", 10, "Helix Medical Devices"], ["HX-PCBA", null, 10, "Helix Medical Devices"], ["SCREW", null, 40, null]]);
    expect(t.bomRev).toBe("A");
  });

  it("leaves out of the kit what a step uses up by itself", async () => {
    // Screws go on at the bench: the step issues them as it reports.
    const [op] = await db.select().from(routingOperations).innerJoin(routings, eq(routings.id, routingOperations.routingId)).where(eq(routings.itemId, id.ctrl));
    await db.update(routingOperations).set({ backflush: true }).where(eq(routingOperations.id, op.routing_operations.id));
    await db.update(bomLines).set({ opSeq: 10 }).where(and(eq(bomLines.bomRevisionId, id.revA), eq(bomLines.componentItemId, id.screw)));
    await db.update(bomLines).set({ opSeq: 5 }).where(and(eq(bomLines.bomRevisionId, id.revA), sql`${bomLines.componentItemId} <> ${id.screw}`));
    const wo = await createWorkOrder(db, actor, { itemId: id.ctrl, qty: 1, dueDate: "2026-12-18" });
    const kit = (await kitFor(db, actor.orgId, wo.id, { today: D }))!;
    // The two displays left on the shelf are for the job due before this one, so none is offered here.
    expect(kit.lines.map((l) => [l.sku, l.automatic, l.places.reduce((s, p) => s + p.pick, 0)])).toEqual([["ENCL", false, 1], ["HX-DISP", false, 0], ["HX-PCBA", false, 1], ["SCREW", true, 0]]);
    expect(kit.lines.find((l) => l.sku === "HX-DISP")).toMatchObject({ short: 1, kept: 2 });
    await db.update(workOrders).set({ status: "cancelled" }).where(eq(workOrders.id, wo.id));
    await db.update(routingOperations).set({ backflush: false }).where(eq(routingOperations.id, op.routing_operations.id));
    await db.update(bomLines).set({ opSeq: null }).where(eq(bomLines.bomRevisionId, id.revA));
  });
});

describe("serial numbers", () => {
  it("counts up, reads a list and writes a run short", () => {
    expect(splitSerial("HX2-0012")).toEqual({ prefix: "HX2-", n: 12, width: 4 });
    expect(splitSerial("ABC")).toBeNull();
    expect(serialRun("HX2-0098", 4)).toEqual(["HX2-0098", "HX2-0099", "HX2-0100", "HX2-0101"]);
    expect(serialRun("9998", 3)).toEqual(["9998", "9999", "10000"]);
    expect(serialRun("ONLY", 1)).toEqual(["ONLY"]);
    expect(() => serialRun("ONLY", 2)).toThrow(/does not end in a number/);
    expect(parseSerials(" A-1, A-2\nA-3;A-3  A-4\n")).toEqual(["A-1", "A-2", "A-3", "A-4"]);
    expect(serialWords(["HX-0003", "HX-0001", "HX-0002", "HX-0007", "HX-0010", "HX-0011", "ZED"])).toBe("HX-0001 to HX-0003, HX-0007, HX-0010 to HX-0011, ZED");
    expect(serialWords([])).toBe("");
  });

  it("numbers each good unit when the job is completed", async () => {
    expect(await nextSerial(db, actor.orgId, id.ctrl)).toBe("PUMP-CTRL-0001");
    await expect(completeWorkOrder(db, actor, { workOrderId: id.wo1, qtyGood: 9.5, locationId: main })).rejects.toThrow(/PUMP-CTRL gets a serial number on each unit/);
    await expect(completeWorkOrder(db, actor, { workOrderId: id.wo1, qtyGood: 9, qtyScrap: 1, locationId: main, serials: ["A", "B"] })).rejects.toThrow(/9 good units need 9 serial numbers; 2 given/);
    // A list that is wrong stops the completion before anything moves.
    expect([await onHand(db, actor.orgId, id.ctrl), (await db.select().from(workOrders).where(eq(workOrders.id, id.wo1)))[0].status]).toEqual([0, "in_progress"]);
    // Nine good, one scrapped: nine numbers, counted up from the first one given.
    const r = await completeWorkOrder(db, actor, { workOrderId: id.wo1, qtyGood: 9, qtyScrap: 1, scrapReason: "cracked housing", locationId: main, firstSerial: "HX2-0101" });
    expect(r.serials).toEqual(["HX2-0101", "HX2-0102", "HX2-0103", "HX2-0104", "HX2-0105", "HX2-0106", "HX2-0107", "HX2-0108", "HX2-0109"]);
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo1));
    const mine = await serialsOfJob(db, actor.orgId, id.wo1);
    expect([mine.length, mine[0].serial, mine.every((s) => !s.shippedAt && !s.lineId)]).toEqual([9, "HX2-0101", true]);
    const rows = await db.select().from(serials).where(eq(serials.workOrderId, id.wo1));
    expect([...new Set(rows.map((s) => s.lotNumber))]).toEqual([wo.number]);
    expect(await nextSerial(db, actor.orgId, id.ctrl)).toBe("HX2-0110");
    expect(await serialCounts(db, actor.orgId)).toEqual({ all: 9, here: 9 });
    id.lot1 = wo.number;
  });

  it("carries on from the highest number on the next job, and never uses one twice", async () => {
    await receiveFromCustomer(db, actor, { itemId: id.disp, qty: 6, locationId: binA, lotNumber: "HXD-2310" });
    await releaseWorkOrder(db, actor, id.wo2);
    const kit = (await kitFor(db, actor.orgId, id.wo2, { today: D }))!;
    // The two left of the old lot go first, then the new lot.
    expect(kit.lines.find((l) => l.sku === "HX-DISP")!.places.map((p) => [p.lot, p.pick])).toEqual([["HXD-2291", 2], ["HXD-2310", 2]]);
    await pickKit(db, actor, id.wo2, kit.lines.flatMap((l) => l.places.filter((p) => p.pick > 0).map((p) => ({ itemId: l.itemId, locationId: p.locationId, lotNumber: p.lot, qty: p.pick }))));
    await expect(completeWorkOrder(db, actor, { workOrderId: id.wo2, qtyGood: 4, locationId: main, serials: ["HX2-0109", "HX2-0110", "HX2-0111", "HX2-0112"] })).rejects.toThrow(/Serial number HX2-0109 is already on this part/);
    const r = await completeWorkOrder(db, actor, { workOrderId: id.wo2, qtyGood: 4, locationId: main });
    expect(r.serials).toEqual(["HX2-0110", "HX2-0111", "HX2-0112", "HX2-0113"]);
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo2));
    id.lot2 = wo.number;
    expect((await serialsOnShelf(db, actor.orgId, id.ctrl)).length).toBe(13);
    expect((await serialsOnShelf(db, actor.orgId, id.ctrl, id.lot2)).map((s) => s.serial)).toEqual(["HX2-0110", "HX2-0111", "HX2-0112", "HX2-0113"]);
  });

  it("packs the units named and fills the rest with the oldest", async () => {
    const order = await createOrder(db, actor, { customerId: id.helix, customerPo: "HX-PO-5521", orderDate: D, lines: [{ itemId: id.ctrl, qty: 11, unitPrice: 60 }] });
    await confirmOrder(db, actor, order.id, { overrideCredit: true });
    const [ol] = await db.select({ id: salesOrderLines.id }).from(salesOrderLines).where(eq(salesOrderLines.orderId, order.id));
    Object.assign(id, { order: order.id, orderLine: ol.id });
    await expect(createShipment(db, actor, { orderId: order.id, lines: [{ orderLineId: ol.id, qty: 2, locationId: main, serials: ["HX2-0101", "HX2-0102", "HX2-0103"] }] })).rejects.toThrow(/3 serial numbers for 2 to ship/);
    await expect(createShipment(db, actor, { orderId: order.id, lines: [{ orderLineId: ol.id, qty: 2, locationId: main, serials: ["HX2-9999"] }] })).rejects.toThrow(/Serial number HX2-9999 is not one of this part's/);
    await expect(createShipment(db, actor, { orderId: order.id, lines: [{ orderLineId: ol.id, qty: 2.5, locationId: main }] })).rejects.toThrow(/ships in whole units/);
    // Three go now: one named from the second job, the other two the oldest on the shelf.
    const sh = await createShipment(db, actor, { orderId: order.id, lines: [{ orderLineId: ol.id, qty: 3, locationId: main, serials: ["HX2-0112"] }] });
    id.sh1 = sh.id;
    const p = (await shipmentPaperwork(db, actor.orgId, sh.id))!;
    expect(p.lines[0].serials).toEqual(["HX2-0101", "HX2-0102", "HX2-0112"]);
    // Packed is spoken for: a second shipment cannot take the same unit, and the shelf no longer offers it.
    await expect(createShipment(db, actor, { orderId: order.id, lines: [{ orderLineId: ol.id, qty: 1, locationId: main, serials: ["HX2-0112"] }] })).rejects.toThrow(/Serial number HX2-0112 is packed on another shipment/);
    expect((await serialsOnShelf(db, actor.orgId, id.ctrl)).length).toBe(10);
    expect((await listSerials(db, actor.orgId, { q: "0112" })).map((s) => [s.serial, s.state, s.shipmentNumber, s.customer])).toEqual([["HX2-0112", "packed", sh.number, "Helix Medical Devices"]]);
  });

  it("ships each unit from the lot it was made in, and puts the numbers on the paperwork", async () => {
    await shipShipment(db, actor, id.sh1, { shippedAt: new Date("2026-11-18T15:00:00Z") });
    // Two units of the first job's lot and one of the second left the shelf.
    expect([await lotOnHand(id.ctrl, id.lot1), await lotOnHand(id.ctrl, id.lot2)]).toEqual([7, 3]);
    const rows = await listSerials(db, actor.orgId, { itemId: id.ctrl });
    expect(rows.filter((s) => s.state === "shipped").map((s) => s.serial).sort()).toEqual(["HX2-0101", "HX2-0102", "HX2-0112"]);
    expect(rows.find((s) => s.serial === "HX2-0112")).toMatchObject({ lot: id.lot2, bomRev: "A", customer: "Helix Medical Devices", state: "shipped" });
    expect(await serialCounts(db, actor.orgId)).toEqual({ all: 13, here: 10 });
    await expect(createShipment(db, actor, { orderId: id.order, lines: [{ orderLineId: id.orderLine, qty: 1, locationId: main, serials: ["HX2-0101"] }] })).rejects.toThrow(/Serial number HX2-0101 has already shipped/);
    const p = (await shipmentPaperwork(db, actor.orgId, id.sh1))!;
    expect([p.lines[0].serials, p.lines[0].lots.sort(), p.lines[0].jobs.map((j) => j.bomRev)]).toEqual([["HX2-0101", "HX2-0102", "HX2-0112"], [id.lot1, id.lot2].sort(), ["A", "A"]]);
    // The customer's own parts were theirs to certify: nothing of theirs is listed as missing.
    expect(p.missing.filter((m) => /HX-DISP|HX-PCBA/.test(m))).toEqual([]);
  });

  it("puts a unit back on the shelf when its draft shipment is deleted", async () => {
    const sh = await createShipment(db, actor, { orderId: id.order, lines: [{ orderLineId: id.orderLine, qty: 2, locationId: main }] });
    expect((await serialsOnShelf(db, actor.orgId, id.ctrl)).length).toBe(8);
    await deleteDraftShipment(db, actor, sh.id);
    expect((await serialsOnShelf(db, actor.orgId, id.ctrl)).map((s) => s.serial).slice(0, 2)).toEqual(["HX2-0103", "HX2-0104"]);
    expect((await serialsOnShelf(db, actor.orgId, id.ctrl)).length).toBe(10);
  });

  it("shows another company nothing", async () => {
    const [other] = await db.insert(orgs).values({ name: "Other Shop", slug: "other-contract" }).returning();
    expect(await fenced(db, other.id, (tx) => tx.select().from(serials))).toEqual([]);
    expect(await fenced(db, other.id, (tx) => tx.select().from(customerParts))).toEqual([]);
    expect((await fenced(db, actor.orgId, (tx) => tx.select().from(serials))).length).toBe(13);
  });
});

describe("the gate: a build from the customer's parts and bought ones", () => {
  it("ships with serial numbers on the certificate, and the customer's parts never touch the books", async () => {
    // Every posting so far, by what it was for.
    const byEvent = await db
      .select({ event: journalEntries.event, n: sql<number>`count(distinct ${journalEntries.id})`.mapWith(Number) })
      .from(journalEntries)
      .where(eq(journalEntries.orgId, actor.orgId))
      .groupBy(journalEntries.event)
      .orderBy(asc(journalEntries.event));
    // Two opening receipts; four issues of bought parts (two parts on each of two jobs); two completions; one scrap;
    // and one shipment that left as two movements, one for each lot in it. None is for a customer's part.
    expect(Object.fromEntries(byEvent.map((e) => [e.event, e.n]))).toEqual({ "inventory.opening": 2, "production.issue": 4, "production.complete": 2, "production.scrap": 1, "sales.ship": 2 });
    // No stock movement of a customer's part carries a cost or a journal entry.
    const theirs = await db.select({ cost: inventoryTransactions.unitCost, je: inventoryTransactions.journalEntryId }).from(inventoryTransactions).innerJoin(items, eq(items.id, inventoryTransactions.itemId)).where(sql`${items.ownerCustomerId} is not null`);
    expect([theirs.length > 8, theirs.every((t) => Number(t.cost) === 0 && t.je === null)]).toEqual([true, true]);
    // The shelf and the inventory account agree to the cent, and the ledger balances.
    const shelf = await inventoryLedgerValue(db, actor.orgId);
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(shelf);
    const [tb] = await db.select({ d: sql<number>`coalesce(sum(${journalLines.debit}), 0)`.mapWith(Number), c: sql<number>`coalesce(sum(${journalLines.credit}), 0)`.mapWith(Number) }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId)).where(eq(journalEntries.orgId, actor.orgId));
    expect(Math.round((tb.d - tb.c) * 100)).toBe(0);
    // What a controller cost: the shop's own material and nothing of the customer's.
    // First job: $80.20 of bought parts over ten units, one scrapped: $8.02 each.
    const [wo1] = await db.select().from(workOrders).where(eq(workOrders.id, id.wo1));
    expect([Number(wo1.materialCost), Number(wo1.qtyComplete), Number(wo1.qtyScrap)]).toEqual([80.2, 9, 1]);
    const p = (await shipmentPaperwork(db, actor.orgId, id.sh1))!;
    expect(p.lines.map((l) => [l.sku, l.qty, l.serials.length])).toEqual([["PUMP-CTRL", 3, 3]]);
    const used = p.lines[0].jobs.flatMap((j) => j.materials.map((m) => `${m.sku}:${m.suppliedBy ? "theirs" : "bought"}`));
    expect([...new Set(used)].sort()).toEqual(["ENCL:bought", "HX-DISP:theirs", "HX-PCBA:theirs", "SCREW:bought"]);
  });
});

describe("a customer's bill of materials, from their sheet", () => {
  const sheet = (rows: Record<string, string>[], extra: Partial<Sheet> = {}): Sheet => ({ name: "Helix PC-200 BOM.csv", headers: Object.keys(rows[0]), rows, ...extra });

  it("finds the columns by what customers call them", () => {
    expect(bomColumns(["Item", "Part Number", "Description", "Qty", "Ref Des", "Supplied By", "Rev"])).toEqual({ partNumber: "Part Number", description: "Description", qty: "Qty", refDes: "Ref Des", supplied: "Supplied By", rev: "Rev" });
    expect(bomColumns(["Find No", "P/N", "Part Description", "QPA", "Reference Designators", "Source"])).toEqual({ partNumber: "P/N", description: "Part Description", qty: "QPA", refDes: "Reference Designators", supplied: "Source", rev: null });
    expect(bomColumns(["Customer Part Number", "Title", "Quantity Per Assembly"])).toMatchObject({ partNumber: "Customer Part Number", description: "Title", qty: "Quantity Per Assembly" });
    expect(bomColumns(["Colour", "Weight"])).toMatchObject({ partNumber: null, qty: null });
  });

  it("reads the lines: one per part, quantities added, and who supplies it", () => {
    const s = sheet([
      { "Part Number": "HX-220", Description: "Controller board", Qty: "1", "Ref Des": "A1", "Supplied By": "Helix" },
      { "Part Number": "4-40 SCREW", Description: "Screw", Qty: "2", "Ref Des": "H1-H2", "Supplied By": "CM to buy" },
      { "Part Number": "4-40 screw", Description: "Screw", Qty: "4", "Ref Des": "H3-H6", "Supplied By": "" },
      { "Part Number": "", Description: "Notes: torque to 4 in-lb", Qty: "", "Ref Des": "", "Supplied By": "" },
      { "Part Number": "HX-LBL", Description: "Label", Qty: "", "Ref Des": "", "Supplied By": "Customer furnished" },
    ]);
    const r = readBomRows(s, bomColumns(s.headers), "Helix Medical Devices");
    expect(r.rows).toEqual([
      { row: 2, partNumber: "HX-220", description: "Controller board", qty: 1, refDes: "A1", supplied: true },
      { row: 3, partNumber: "4-40 SCREW", description: "Screw", qty: 6, refDes: "H1-H2, H3-H6", supplied: false },
    ]);
    expect(r.problems).toEqual(["Row 6: HX-LBL has no quantity."]);
    // The revision: a column, the lines above the header, or the file's name.
    expect(readBomRows(sheet([{ PN: "X", Qty: "1", Rev: "C" }, { PN: "Y", Qty: "2", Rev: "C" }]), { partNumber: "PN", description: null, qty: "Qty", refDes: null, supplied: null, rev: "Rev" }).rev).toBe("C");
    expect(readBomRows(sheet([{ PN: "X", Qty: "1" }], { preamble: "Helix Medical | PC-200 Pump Controller | Revision: D | 2026" }), { partNumber: "PN", description: null, qty: "Qty", refDes: null, supplied: null, rev: null }).rev).toBe("D");
    expect(readBomRows(sheet([{ PN: "X", Qty: "1" }], { name: "PC-200 BOM rev E.xlsx" }), { partNumber: "PN", description: null, qty: "Qty", refDes: null, supplied: null, rev: null }).rev).toBe("E");
    expect(readBomRows(sheet([{ PN: "X", Qty: "1" }]), { partNumber: null, description: null, qty: null, refDes: null, supplied: null, rev: null }).problems.length).toBe(2);
    expect([nextRev([]), nextRev(["A"]), nextRev(["A", "B", "C"]), nextRev(["1", "2"]), nextRev(["Z"])]).toEqual(["A", "B", "D", "3", "2"]);
  });

  it("reads a file with a title block above the header", () => {
    const csv = [
      "Helix Medical Devices,PC-200 Pump Controller,Revision: C,,,",
      "Find No,P/N,Part Description,QPA,Reference Designators,Source",
      "1,70-2231,ENCLOSURE MACHINED ABS,1,,CM",
      "2,70-0098,SCREW M3X8 PH,4,H1-H4,CM",
      "3,70-0098,SCREW M3X8 PH,4,H5-H8,CM",
      "4,HX-PCBA-220,CONTROLLER BOARD,1,A1,Helix",
      ",,Torque glands to 2.5 Nm,,,",
    ].join("\n");
    // Read as any sheet, the title block is taken for the header; told what a BOM's header looks like, the right row is.
    expect(parseSpreadsheet("Helix PC-200 BOM.csv", Buffer.from(csv))[0].headers[0]).toBe("Helix Medical Devices");
    const [s] = parseSpreadsheet("Helix PC-200 BOM.csv", Buffer.from(csv), isBomHeader);
    expect(s.headers).toEqual(["Find No", "P/N", "Part Description", "QPA", "Reference Designators", "Source"]);
    expect(s.preamble).toBe("Helix Medical Devices PC-200 Pump Controller Revision: C");
    const r = readBomRows(s, bomColumns(s.headers), "Helix Medical Devices");
    expect([r.rev, r.problems]).toEqual(["C", []]);
    expect(r.rows.map((x) => [x.partNumber, x.qty, x.refDes, x.supplied])).toEqual([["70-2231", 1, null, false], ["70-0098", 8, "H1-H4, H5-H8", false], ["HX-PCBA-220", 1, "A1", true]]);
    expect(isBomHeader(["Colour", "Weight"])).toBe(false);
  });

  it("matches a line by the customer's number, the part number here, or a vendor's", async () => {
    await db.insert(customerParts).values({ orgId: actor.orgId, customerId: id.helix, itemId: id.pcba, partNumber: "HX-220" });
    await db.insert(vendorItems).values({ orgId: actor.orgId, vendorId: id.vend, itemId: id.encl, vendorPartNo: "CP-ABS-114", lastCost: 7.7, preferred: true });
    const rows = [
      { row: 2, partNumber: "hx-220", description: "", qty: 1, refDes: null, supplied: null },
      { row: 3, partNumber: "screw", description: "", qty: 4, refDes: null, supplied: null },
      { row: 4, partNumber: "CP-ABS-114", description: "", qty: 1, refDes: null, supplied: null },
      { row: 5, partNumber: "HX-LBL-UDI", description: "UDI label", qty: 1, refDes: null, supplied: true },
    ];
    const m = await matchBomRows(db, actor.orgId, id.helix, rows);
    expect(m.map((x) => [x.partNumber, x.match?.sku ?? null, x.match?.how ?? null, x.match?.supplied ?? null])).toEqual([
      ["hx-220", "HX-PCBA", "their number", true],
      ["screw", "SCREW", "your part number", false],
      ["CP-ABS-114", "ENCL", "a vendor's part number", false],
      ["HX-LBL-UDI", null, null, null],
    ]);
    // Another customer's number for a part is not this customer's.
    expect((await matchBomRows(db, actor.orgId, id.orion, rows))[0].match).toBeNull();
  });

  it("sets the sheet against the revision in force", async () => {
    const cur = await currentBomLines(db, actor.orgId, id.ctrl);
    expect([cur.rev, cur.lines.map((l) => [l.sku, l.qty])]).toEqual(["A", [["ENCL", 1], ["SCREW", 4], ["HX-PCBA", 1], ["HX-DISP", 1]]]);
    const d = diffBom(cur.lines, [
      { itemId: id.encl, sku: "ENCL", name: "Enclosure", qty: 1 },
      { itemId: id.screw, sku: "SCREW", name: "Screw M4", qty: 6 },
      { itemId: id.pcba, sku: "HX-PCBA", name: "Controller board", qty: 1 },
      { itemId: null, sku: "HX-LBL-UDI", name: "UDI label", qty: 1 },
    ]);
    expect(d.map((x) => [x.kind, x.sku, x.was, x.now])).toEqual([["changed", "SCREW", 4, 6], ["added", "HX-LBL-UDI", null, 1], ["removed", "HX-DISP", 1, null], ["same", "ENCL", 1, 1], ["same", "HX-PCBA", 1, 1]]);
  });

  it("saves the sheet as a new revision, and open jobs keep theirs", async () => {
    // A job released to revision A stays on it.
    await receiveFromCustomer(db, actor, { itemId: id.disp, qty: 5, locationId: binA, lotNumber: "HXD-2310" });
    const open = await createWorkOrder(db, actor, { itemId: id.ctrl, qty: 2, dueDate: "2026-12-04" });
    await db.update(bomLines).set({ opSeq: 10, scrapPct: 2 }).where(and(eq(bomLines.bomRevisionId, id.revA), eq(bomLines.componentItemId, id.screw)));
    const lines = [
      { partNumber: "CP-ABS-114", description: "Enclosure", qty: 1, refDes: null, action: "use" as const, itemId: id.encl },
      { partNumber: "screw", description: "Screw", qty: 6, refDes: "H1-H6", action: "use" as const, itemId: id.screw },
      { partNumber: "HX-220", description: "Controller board", qty: 1, refDes: "A1", action: "use" as const, itemId: id.pcba },
      { partNumber: "HX-LBL-UDI", description: "UDI label", qty: 1, refDes: null, action: "supplied" as const },
      { partNumber: "GSK-80", description: "Gasket", qty: 1, refDes: null, action: "buy" as const },
      { partNumber: "HX-MANUAL", description: "Printed manual", qty: 1, refDes: null, action: "skip" as const },
    ];
    await expect(saveBomRevision(db, actor, { itemId: id.ctrl, customerId: id.helix, rev: "a", lines })).rejects.toThrow(/PUMP-CTRL already has a revision a/);
    await expect(saveBomRevision(db, actor, { itemId: id.ctrl, customerId: null, rev: "B", lines })).rejects.toThrow(/say whose bill of materials this is/);
    await expect(saveBomRevision(db, actor, { itemId: id.encl, customerId: id.helix, rev: "B", lines })).rejects.toThrow(/ENCL is not made here/);
    const saved = await db.transaction((tx) => saveBomRevision(tx, actor, { itemId: id.ctrl, customerId: id.helix, rev: "B", filename: "Helix PC-200 BOM rev B.csv", lines }));
    expect([saved.rev, saved.lines, saved.created, saved.replaced]).toEqual(["B", 5, 2, "A"]);
    const revs = await db.select().from(bomRevisions).where(eq(bomRevisions.itemId, id.ctrl)).orderBy(asc(bomRevisions.createdAt));
    expect(revs.map((r) => [r.rev, r.status, r.source])).toEqual([["A", "obsolete", null], ["B", "active", "Helix PC-200 BOM rev B.csv"]]);
    const now = await db.select({ sku: items.sku, qty: bomLines.qty, refDes: bomLines.refDes, opSeq: bomLines.opSeq, scrap: bomLines.scrapPct, owner: items.ownerCustomerId, cost: items.standardCost, type: items.type }).from(bomLines).innerJoin(items, eq(items.id, bomLines.componentItemId)).where(eq(bomLines.bomRevisionId, saved.revId)).orderBy(asc(bomLines.position));
    expect(now.map((l) => [l.sku, Number(l.qty), l.refDes, l.opSeq, Number(l.scrap), l.owner === id.helix])).toEqual([
      ["ENCL", 1, null, null, 0, false],
      // The screws keep the step they are used at and their scrap allowance from revision A.
      ["SCREW", 6, "H1-H6", 10, 2, false],
      ["HX-PCBA", 1, "A1", null, 0, true],
      // New parts: the label is the customer's and costs nothing; the gasket is bought.
      ["HX-LBL-UDI", 1, null, null, 0, true],
      ["GSK-80", 1, null, null, 0, false],
    ]);
    // Their number for the enclosure is remembered; the screw's was the part number here, so there is nothing to remember.
    expect((await db.select({ pn: customerParts.partNumber, sku: items.sku }).from(customerParts).innerJoin(items, eq(items.id, customerParts.itemId)).where(eq(customerParts.customerId, id.helix)).orderBy(asc(customerParts.partNumber))).map((c) => [c.pn, c.sku])).toEqual([["CP-ABS-114", "ENCL"], ["HX-220", "HX-PCBA"]]);
    // The new label starts in the place kept for customers' parts; the gasket, the shop's own, has no place yet.
    const made = await db.select({ sku: items.sku, home: items.defaultLocationId }).from(items).where(and(eq(items.orgId, actor.orgId), sql`${items.sku} in ('HX-LBL-UDI', 'GSK-80')`)).orderBy(asc(items.sku));
    expect(made.map((m) => [m.sku, m.home])).toEqual([["GSK-80", null], ["HX-LBL-UDI", binA]]);
    // The standard cost follows: $7.70 + 6 x $0.08 x 1.02 + a gasket with no cost yet + $10.00 labour.
    const [ctrl] = await db.select().from(items).where(eq(items.id, id.ctrl));
    expect(Number(ctrl.standardCost)).toBe(18.1896);
    // The open job still wants what revision A said; a new job wants revision B.
    expect((await materialsOf(open.id)).map((m) => [m.sku, Number(m.m.qtyRequired)])).toEqual([["ENCL", 2], ["HX-DISP", 2], ["HX-PCBA", 2], ["SCREW", 8]]);
    expect((await jobTrace(db, actor.orgId, open.id))?.bomRev).toBe("A");
    const next = await createWorkOrder(db, actor, { itemId: id.ctrl, qty: 2, dueDate: "2026-12-11" });
    expect((await materialsOf(next.id)).map((m) => [m.sku, Number(m.m.qtyRequired)])).toEqual([["ENCL", 2], ["GSK-80", 2], ["HX-LBL-UDI", 2], ["HX-PCBA", 2], ["SCREW", 12.24]]);
    expect((await jobTrace(db, actor.orgId, next.id))?.bomRev).toBe("B");
    // The new job waits on the label, which is the customer's to send; the gasket is the shop's to buy.
    const jm = (await materialsPlan(db, actor.orgId, { today: D })).jobs.get(next.id)!;
    expect(jm.needs.filter((n) => n.short > 0).map((n) => [n.sku, sourceWords(n)])).toEqual([["HX-LBL-UDI", "to come from Helix Medical Devices"], ["GSK-80", "not ordered yet"]]);
    expect((await shortageReport(db, actor.orgId)).map((s) => s.sku)).toContain("GSK-80");
    await db.update(workOrders).set({ status: "cancelled" }).where(sql`${workOrders.id} in (${open.id}, ${next.id})`);
  });

  it("refuses a sheet that puts the part inside itself", async () => {
    await expect(db.transaction((tx) => saveBomRevision(tx, actor, { itemId: id.ctrl, customerId: id.helix, rev: "C", lines: [{ partNumber: "PUMP-CTRL", description: "", qty: 1, refDes: null, action: "use", itemId: id.ctrl }] }))).rejects.toThrow(/a part cannot be on its own bill of materials/);
    expect((await db.select().from(bomRevisions).where(eq(bomRevisions.itemId, id.ctrl))).map((r) => r.rev).sort()).toEqual(["A", "B"]);
  });

  it("draws a sample sheet with three changes to find", async () => {
    const s = await sampleBomSheet(db, actor.orgId, id.ctrl, id.helix);
    expect(s.filename).toBe("PUMP-CTRL BOM rev C (sample).csv");
    // Revision B in Helix's numbers: the part used most goes up by two, the last bought part goes, a label is added.
    expect(s.sheet.rows.map((r) => [r["Part Number"], r.Qty, r["Supplied By"]])).toEqual([
      ["CP-ABS-114", "1", "Buy"],
      ["SCREW", "8", "Buy"],
      ["HX-220", "1", "Helix Medical Devices"],
      ["HX-LBL-UDI", "1", "Helix Medical Devices"],
      ["PUMP-CTRL-LBL", "1", "Helix Medical Devices"],
    ]);
    const read = readBomRows(s.sheet, bomColumns(s.sheet.headers), "Helix Medical Devices");
    expect([read.rev, read.problems]).toEqual(["C", []]);
    const rows = await matchBomRows(db, actor.orgId, id.helix, read.rows);
    const cur = await currentBomLines(db, actor.orgId, id.ctrl);
    const d = diffBom(cur.lines, rows.map((r) => ({ itemId: r.match?.itemId ?? null, sku: r.match?.sku ?? r.partNumber, name: r.match?.name ?? r.description, qty: r.qty })));
    expect(d.filter((x) => x.kind !== "same").map((x) => [x.kind, x.sku, x.was, x.now])).toEqual([["changed", "SCREW", 6, 8], ["added", "PUMP-CTRL-LBL", null, 1], ["removed", "GSK-80", 1, null]]);
    expect(rows.find((r) => r.partNumber === "PUMP-CTRL-LBL")).toMatchObject({ match: null, supplied: true });
  });
});
