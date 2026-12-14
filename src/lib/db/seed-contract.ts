/**
 * For checkpoint 13 in the sample factory: a contract build.
 *
 * Helix Medical Devices has Northline build its PC-200 pump controller. Helix
 * sends its own board, display and label; Northline buys the enclosure, the
 * cable glands and the screws, puts it together, tests it and gives each one
 * a serial number. A first lot of 12 went out three weeks ago to revision A,
 * with its serial numbers on the certificate. Helix has since sent revision B
 * of its bill of materials (two more screws and a label), and two orders are
 * open: 12 that are clear to build today, and 20 that wait for boards and
 * displays Helix has yet to send.
 *
 * Runs last, over what the earlier stages made, and draws nothing from the
 * shared random sequence.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { bomLines, bomRevisions, customerParts, customers, employees, inspectionPlans, inspections, items, locations, lots, orgs, routingOperations, routings, vendorItems, vendors, workCenters, workOrderOperations, workOrders, type Measurement } from "./schema";
import type { DemoUsers } from "./seed";
import { addDays, today } from "@/lib/money";
import { moveStock } from "@/modules/inventory/service";
import { refreshStandardCost } from "@/modules/items/service";
import { confirmOrder, createOrder } from "@/modules/sales/service";
import { completeWorkOrder, createWorkOrdersForOrder, recordLabor } from "@/modules/production/service";
import { createInvoiceFromShipment, recordCustomerPayment, shipOrderInFull } from "@/modules/shipping/service";
import { receiveFromCustomer } from "@/modules/contract/supplied";
import { kitFor, pickKit } from "@/modules/contract/kits";
import { saveBomRevision } from "@/modules/contract/bom-import";

const KITTING = "Northline Kitting & Assembly";
export const CONTRACT_PART = "PC-200";
const at = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00Z`);
/** The same moment as text, for the updates written out in SQL. */
const stamp = (day: string, hour: number) => at(day, hour).toISOString();

export async function seedContract(db: DbOrTx, u: DemoUsers) {
  const [org] = await db.select().from(orgs).where(eq(orgs.name, KITTING));
  if (!org) return;
  const [done] = await db.select({ id: items.id }).from(items).where(and(eq(items.orgId, org.id), eq(items.sku, CONTRACT_PART)));
  if (done) return;
  const actor = { orgId: org.id, userId: u.owner.id };
  const T = today();
  const overheadPct = org.settings.overheadPct ?? 25;
  const [helix] = await db.select().from(customers).where(and(eq(customers.orgId, org.id), eq(customers.name, "Helix Medical Devices")));
  const [main] = await db.select().from(locations).where(and(eq(locations.orgId, org.id), eq(locations.code, "MAIN")));
  if (!helix || !main) return;
  const vendorRows = await db.select().from(vendors).where(eq(vendors.orgId, org.id));
  const vend = (name: string) => vendorRows.find((v) => v.name === name)?.id ?? null;
  const centers = await db.select().from(workCenters).where(eq(workCenters.orgId, org.id));
  const wc = (code: string) => centers.find((c) => c.code === code)?.id ?? null;
  const people = await db.select().from(employees).where(eq(employees.orgId, org.id));
  const who = (name: string) => (people.find((p) => p.name === name) ?? people[0]).id;

  // The customer's parts are kept in a place of their own.
  const [cust] = await db.insert(locations).values({ orgId: org.id, code: "CUST", name: "Customers' own parts", type: "customer" }).returning();

  // What Northline buys for the build, with stock on the shelf and a price from each vendor.
  const bought: [string, string, number, string, string, number, number, number][] = [
    // sku, name, cost, vendor, the vendor's part number, reorder point, reorder quantity, on the shelf
    ["ENC-PC-200", "Enclosure, pump controller, machined ABS", 6.4, "Coastal Plastics", "CP-ABS-2231", 20, 60, 80],
    ["GLAND-M12", "Cable gland M12", 0.85, "Allied Electronics", "AE-GLD-M12", 40, 200, 150],
    ["SCR-M3-8", "Screw M3x8 pan head", 0.04, "Precision Fasteners Inc", "PF-M3-8-PH", 200, 1000, 1000],
  ];
  const id: Record<string, string> = {};
  for (const [sku, name, cost, vendorName, vendorNo, rp, rq, onShelf] of bought) {
    const [it] = await db.insert(items).values({ orgId: org.id, sku, name, type: "buy", uom: "ea", standardCost: cost, lastCost: cost, reorderPoint: rp, reorderQty: rq, leadTimeDays: 7, preferredVendorId: vend(vendorName), category: "Contract builds" }).returning();
    id[sku] = it.id;
    const vendorId = vend(vendorName);
    if (vendorId) await db.insert(vendorItems).values({ orgId: org.id, vendorId, itemId: it.id, vendorPartNo: vendorNo, lastCost: cost, leadTimeDays: 7, preferred: true }).onConflictDoNothing();
    await moveStock(db, { orgId: org.id, userId: u.owner.id, itemId: it.id, locationId: main.id, qty: onShelf, unitCost: cost, type: "receipt", refType: "opening", memo: "Opening stock", date: addDays(T, -60), glEvent: "inventory.opening" });
  }
  // What Helix supplies: theirs, so no cost, no vendor, no reorder.
  const supplied: [string, string, boolean][] = [
    ["HX-PCBA-220", "Controller board, tested (Helix)", true],
    ["HX-DISP-35", "Display module 3.5 in (Helix)", false],
  ];
  for (const [sku, name, trackLots] of supplied) {
    const [it] = await db.insert(items).values({ orgId: org.id, sku, name, type: "buy", uom: "ea", ownerCustomerId: helix.id, trackLots, defaultLocationId: cust.id, category: "Contract builds" }).returning();
    id[sku] = it.id;
  }
  // The controller itself: made here, each one numbered.
  const [part] = await db
    .insert(items)
    .values({ orgId: org.id, sku: CONTRACT_PART, name: "Pump controller PC-200 (Helix build)", type: "make", uom: "ea", salesPrice: 38, leadTimeDays: 10, batchSize: 12, trackLots: true, trackSerials: true, revision: "A", drawingNumber: "HMD-70-2200", category: "Contract builds" })
    .returning();
  id[CONTRACT_PART] = part.id;
  // Helix's numbers for the controller and for the parts Northline buys.
  await db.insert(customerParts).values(
    ([[CONTRACT_PART, "70-2200"], ["ENC-PC-200", "70-2231"], ["GLAND-M12", "70-0412"], ["SCR-M3-8", "70-0098"]] as const).map(([sku, partNumber]) => ({ orgId: org.id, customerId: helix.id, itemId: id[sku], partNumber })),
  );
  // Revision A, as Helix first sent it, and how it is put together.
  const [revA] = await db.insert(bomRevisions).values({ orgId: org.id, itemId: part.id, rev: "A", status: "active", effectiveFrom: at(addDays(T, -45), 14), source: "Helix PC-200 BOM rev A.xlsx" }).returning();
  await db.insert(bomLines).values(
    ([["ENC-PC-200", 1, null], ["GLAND-M12", 2, "J1, J2"], ["SCR-M3-8", 4, "H1-H4"], ["HX-PCBA-220", 1, "A1"], ["HX-DISP-35", 1, "A2"]] as const).map(([sku, qty, refDes], i) => ({ orgId: org.id, bomRevisionId: revA.id, componentItemId: id[sku], qty, refDes, position: (i + 1) * 10 })),
  );
  const [rt] = await db.insert(routings).values({ orgId: org.id, itemId: part.id, rev: "A", status: "active" }).returning();
  await db.insert(routingOperations).values([
    { orgId: org.id, routingId: rt.id, seq: 10, name: "Assemble", workCenterId: wc("ASM"), setupHours: 0.25, runHoursPerUnit: 9 / 60, instructions: "Board and display into the enclosure, glands torqued to 2.5 Nm" },
    { orgId: org.id, routingId: rt.id, seq: 20, name: "Function test", workCenterId: wc("ASM"), setupHours: 0.1, runHoursPerUnit: 4 / 60, instructions: "Helix test procedure TP-2200" },
    { orgId: org.id, routingId: rt.id, seq: 30, name: "Label and pack", workCenterId: wc("PACK"), setupHours: 0, runHoursPerUnit: 2 / 60 },
  ]);
  await refreshStandardCost(db, org.id, part.id, { overheadPct });

  // Helix's first delivery, six weeks ago: 30 boards under their lot, and 30 displays.
  const firstIn = addDays(T, -40);
  await receiveFromCustomer(db, actor, { itemId: id["HX-PCBA-220"], qty: 30, locationId: cust.id, lotNumber: "HX-L2291", reference: "Helix packing list 88-4410", date: firstIn });
  await receiveFromCustomer(db, actor, { itemId: id["HX-DISP-35"], qty: 30, locationId: cust.id, reference: "Helix packing list 88-4410", date: firstIn });

  // The first 12, built to revision A and shipped three weeks ago with their serial numbers.
  const built = addDays(T, -23);
  const shippedOn = addDays(T, -22);
  const order1 = await createOrder(db, actor, { customerId: helix.id, customerPo: "HELIX-PO-70112", orderDate: addDays(T, -38), promisedDate: addDays(T, -20), lines: [{ itemId: part.id, qty: 12, unitPrice: 38 }] });
  await confirmOrder(db, actor, order1.id, { overrideCredit: true });
  const [wo1] = await createWorkOrdersForOrder(db, actor, order1.id);
  const kit1 = await kitFor(db, org.id, wo1.id, { today: T });
  await pickKit(db, actor, wo1.id, (kit1?.lines ?? []).flatMap((l) => l.places.filter((p) => p.pick > 0).map((p) => ({ itemId: l.itemId, locationId: p.locationId, lotNumber: p.lot, qty: p.pick }))));
  const ops1 = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo1.id)).orderBy(workOrderOperations.seq);
  const hours: Record<string, [string, number]> = { Assemble: ["Grace Kim", 2.1], "Function test": ["Grace Kim", 0.85], "Label and pack": ["Jess Taylor", 0.45] };
  for (const op of ops1) {
    const [name, h] = hours[op.name] ?? ["Grace Kim", 0.5];
    await recordLabor(db, actor, { operationId: op.id, employeeId: who(name), hours: h, qtyGood: 12, operationComplete: true });
  }
  const [finalPlan] = await db.select().from(inspectionPlans).where(and(eq(inspectionPlans.orgId, org.id), eq(inspectionPlans.stage, "final")));
  if (finalPlan) {
    const measurements: Measurement[] = finalPlan.checklist.map((c) => ({ name: c.name, pass: true }));
    await db.insert(inspections).values({ orgId: org.id, planId: finalPlan.id, stage: "final", refType: "wo", refId: wo1.id, itemId: part.id, qtyInspected: 3, qtyRejected: 0, result: "pass", measurements, inspectedBy: u.floor.id, inspectedAt: at(built, 15) });
  }
  await completeWorkOrder(db, actor, { workOrderId: wo1.id, qtyGood: 12, qtyScrap: 0, locationId: main.id, overheadPct, firstSerial: "PC2-0001" });
  const sh1 = await shipOrderInFull(db, actor, order1.id, main.id, { carrier: "UPS", tracking: "1Z70112HX", shippedAt: at(shippedOn, 15) });
  const inv1 = await createInvoiceFromShipment(db, actor, { shipmentId: sh1.id, issueDate: shippedOn, taxRatePct: 0 });
  await recordCustomerPayment(db, actor, { invoiceId: inv1.id, amount: Number(inv1.total), paidAt: addDays(T, -3), method: "ach", reference: "ACH 70112" });
  // All of that happened then, not the day this data was made.
  await db.update(workOrders).set({ completedAt: at(built, 16), startDate: addDays(T, -27) }).where(eq(workOrders.id, wo1.id));
  await db.update(lots).set({ receivedAt: built }).where(and(eq(lots.orgId, org.id), eq(lots.itemId, part.id), eq(lots.lotNumber, wo1.number)));
  for (const [sku] of bought) await db.execute(sql`update inventory_transactions set posted_at = ${stamp(addDays(T, -60), 9)}::timestamptz where org_id = ${org.id} and item_id = ${id[sku]} and ref_type = 'opening'`);
  await db.execute(sql`update inventory_transactions set posted_at = ${stamp(firstIn, 14)}::timestamptz where org_id = ${org.id} and ref_type = 'customer' and ref_id = ${helix.id}`);
  await db.execute(sql`update inventory_transactions set posted_at = ${stamp(addDays(T, -27), 14)}::timestamptz where org_id = ${org.id} and ref_type = 'wo' and ref_id = ${wo1.id} and type = 'issue'`);
  await db.execute(sql`update inventory_transactions set posted_at = ${stamp(built, 16)}::timestamptz where org_id = ${org.id} and ref_type = 'wo' and ref_id = ${wo1.id} and type = 'complete'`);
  await db.execute(sql`update inventory_transactions set posted_at = ${stamp(shippedOn, 15)}::timestamptz where org_id = ${org.id} and ref_type = 'shipment' and ref_id = ${sh1.id}`);
  await db.execute(sql`update journal_entries set entry_date = ${built}::date where org_id = ${org.id} and source_type = 'wo' and source_id = ${wo1.id}`);
  await db.execute(sql`update labor_entries set started_at = ${stamp(built, 9)}::timestamptz, ended_at = ${stamp(built, 12)}::timestamptz where work_order_operation_id in (select id from work_order_operations where work_order_id = ${wo1.id})`);
  await db.execute(sql`update serials set created_at = ${stamp(built, 16)}::timestamptz where org_id = ${org.id} and work_order_id = ${wo1.id}`);

  // Two weeks ago Helix sent revision B: two more screws and a UDI label they supply. Read from their sheet.
  const revB = await saveBomRevision(db, actor, {
    itemId: part.id,
    customerId: helix.id,
    rev: "B",
    filename: "Helix PC-200 BOM rev B.xlsx",
    overheadPct,
    lines: [
      { partNumber: "70-2231", description: "Enclosure, machined ABS", qty: 1, refDes: null, action: "use", itemId: id["ENC-PC-200"] },
      { partNumber: "70-0412", description: "Cable gland M12", qty: 2, refDes: "J1, J2", action: "use", itemId: id["GLAND-M12"] },
      { partNumber: "70-0098", description: "Screw M3x8", qty: 6, refDes: "H1-H6", action: "use", itemId: id["SCR-M3-8"] },
      { partNumber: "HX-PCBA-220", description: "Controller board, tested", qty: 1, refDes: "A1", action: "use", itemId: id["HX-PCBA-220"] },
      { partNumber: "HX-DISP-35", description: "Display module 3.5 in", qty: 1, refDes: "A2", action: "use", itemId: id["HX-DISP-35"] },
      { partNumber: "HX-LBL-UDI", description: "UDI label, PC-200 (Helix)", qty: 1, refDes: null, action: "supplied" },
    ],
  });
  const changed = at(addDays(T, -15), 10);
  await db.update(bomRevisions).set({ effectiveFrom: changed, createdAt: changed }).where(eq(bomRevisions.id, revB.revId));
  await db.update(bomRevisions).set({ createdAt: at(addDays(T, -45), 14) }).where(eq(bomRevisions.id, revA.id));
  const [label] = await db.select().from(items).where(and(eq(items.orgId, org.id), eq(items.sku, "HX-LBL-UDI")));
  await db.update(items).set({ defaultLocationId: cust.id, category: "Contract builds" }).where(eq(items.id, label.id));
  // The labels came last week.
  const labelsIn = addDays(T, -6);
  await receiveFromCustomer(db, actor, { itemId: label.id, qty: 40, locationId: cust.id, reference: "Helix packing list 88-4502", date: labelsIn });
  await db.execute(sql`update inventory_transactions set posted_at = ${stamp(labelsIn, 11)}::timestamptz where org_id = ${org.id} and item_id = ${label.id}`);

  // Two orders open. Twelve due in nine days: every part is here. Twenty due in a month: Helix has 14 boards and 14 displays still to send.
  const order2 = await createOrder(db, actor, { customerId: helix.id, customerPo: "HELIX-PO-70188", orderDate: addDays(T, -5), promisedDate: addDays(T, 9), lines: [{ itemId: part.id, qty: 12, unitPrice: 38 }] });
  await confirmOrder(db, actor, order2.id, { overrideCredit: true });
  await createWorkOrdersForOrder(db, actor, order2.id);
  const order3 = await createOrder(db, actor, { customerId: helix.id, customerPo: "HELIX-PO-70203", orderDate: addDays(T, -2), promisedDate: addDays(T, 30), lines: [{ itemId: part.id, qty: 20, unitPrice: 38 }] });
  await confirmOrder(db, actor, order3.id, { overrideCredit: true });
  await createWorkOrdersForOrder(db, actor, order3.id);
}
