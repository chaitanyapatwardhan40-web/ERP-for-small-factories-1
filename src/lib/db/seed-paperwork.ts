/**
 * For checkpoint 12 in the sample companies: paperwork an auditor can follow.
 *
 * Every heat of material that came from a vendor has its mill cert on file,
 * bar the newest one in the job shop (received and not yet scanned, so the
 * demo shows what "not on file" looks like). Parts that went out for
 * anodizing, passivation or powder coat came back with the vendor's cert on
 * the receipt. Each of the job shop's jobs has its first article once the
 * first step is done, and its final inspection once it is finished.
 *
 * Runs last, over what the earlier stages made, and draws nothing from the
 * shared random sequence.
 */
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { attachments, inspectionPlans, inspections, items, lots, orgs, purchaseOrderLines, purchaseOrders, receiptLines, receipts, salesOrderLines, salesOrders, shipmentLines, shipments, vendors, workOrderOperations, workOrders, type Measurement } from "./schema";
import type { DemoUsers } from "./seed";
import { JOB_SHOP } from "./seed-jobshop";
import { SAMPLE_CERT_BYTES, sampleCertKey } from "@/modules/documents/sample-cert";
import { addDays, today } from "@/lib/money";
import { buyUnit, qtyWords } from "@/lib/units";

const KITTING = "Northline Kitting & Assembly";
const at = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00Z`);

async function certs(db: DbOrTx, orgName: string, u: DemoUsers, opts: { leaveNewest: boolean }) {
  const [org] = await db.select().from(orgs).where(eq(orgs.name, orgName));
  if (!org) return;
  const us = org.settings.company?.legalName || org.name;
  const have = new Set((await db.select({ id: attachments.entityId }).from(attachments).where(and(eq(attachments.orgId, org.id), inArray(attachments.entityType, ["lot", "receipt"]), eq(attachments.kind, "cert")))).map((r) => r.id));

  // Mill certs: one for each heat a vendor sent.
  const heats = await db
    .select({ lot: lots, sku: items.sku, name: items.name, uom: items.uom, purchaseUom: items.purchaseUom, purchaseFactor: items.purchaseFactor, vendor: vendors.name, po: purchaseOrders.number })
    .from(lots)
    .innerJoin(items, eq(items.id, lots.itemId))
    .innerJoin(vendors, eq(vendors.id, lots.vendorId))
    .leftJoin(receipts, eq(receipts.id, lots.receiptId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, receipts.poId))
    .where(and(eq(lots.orgId, org.id), isNotNull(lots.vendorId)))
    .orderBy(sql`${lots.receivedAt} desc nulls last`, asc(lots.lotNumber));
  const skip = opts.leaveNewest ? heats[0]?.lot.id : undefined;
  for (const h of heats) {
    if (h.lot.id === skip || have.has(h.lot.id)) continue;
    const b = buyUnit(h);
    const got = Number(h.lot.qtyReceived);
    const pieces = got / b.factor;
    const qty = b.converts && Number.isInteger(pieces) ? `${qtyWords(pieces, b.uom)} (${qtyWords(got, h.uom)})` : qtyWords(got, h.uom);
    const day = h.lot.receivedAt ?? today();
    await db.insert(attachments).values({
      orgId: org.id,
      entityType: "lot",
      entityId: h.lot.id,
      filename: `MTR-${h.lot.lotNumber}.pdf`,
      mime: "application/pdf",
      size: SAMPLE_CERT_BYTES,
      storageKey: sampleCertKey({ kind: "mill", from: h.vendor, to: us, po: h.po ?? "On the shelf at go-live", material: h.name, heat: h.lot.lotNumber, qty }),
      kind: "cert",
      note: h.po ? `${h.lot.lotNumber} from ${h.po}` : `${h.lot.lotNumber}, on the shelf at go-live`,
      uploadedBy: u.office.id,
      createdAt: at(day, 15),
    });
  }

  // Vendors' certs: one on each receipt of parts back from outside work.
  const back = await db
    .select({ r: receipts, po: purchaseOrders.number, vendor: vendors.name, sku: items.sku, rev: items.revision, qty: receiptLines.qty, description: purchaseOrderLines.description, step: workOrderOperations.name })
    .from(receiptLines)
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, receipts.poId))
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, receiptLines.poLineId))
    .innerJoin(items, eq(items.id, receiptLines.itemId))
    .leftJoin(workOrderOperations, eq(workOrderOperations.id, purchaseOrderLines.workOrderOperationId))
    .where(and(eq(receipts.orgId, org.id), isNotNull(purchaseOrders.workOrderId)))
    .orderBy(asc(receipts.number));
  for (const b of back) {
    if (have.has(b.r.id)) continue;
    have.add(b.r.id);
    await db.insert(attachments).values({
      orgId: org.id,
      entityType: "receipt",
      entityId: b.r.id,
      filename: `CofC-${b.po}.pdf`,
      mime: "application/pdf",
      size: SAMPLE_CERT_BYTES,
      storageKey: sampleCertKey({ kind: "process", from: b.vendor, to: us, po: b.po, part: b.sku, rev: b.rev ?? "", qty: String(Number(b.qty)), process: b.step ?? b.description.split(":")[0] }),
      kind: "cert",
      note: b.description,
      uploadedBy: u.office.id,
      createdAt: b.r.receivedAt,
    });
  }
}

/** The job shop's inspections: a first article on every job past its first step, a final on every finished one. */
async function jobInspections(db: DbOrTx, u: DemoUsers) {
  const [org] = await db.select().from(orgs).where(eq(orgs.name, JOB_SHOP));
  if (!org) return;
  const plans = await db.select().from(inspectionPlans).where(eq(inspectionPlans.orgId, org.id));
  const first = plans.find((p) => p.stage === "in_process");
  const final = plans.find((p) => p.stage === "final");
  if (!first || !final) return;
  const T = today();
  const jobs = await db
    .select({ wo: workOrders, ordered: salesOrders.orderDate, lineId: salesOrderLines.id })
    .from(workOrders)
    .leftJoin(salesOrderLines, eq(salesOrderLines.id, workOrders.salesOrderLineId))
    .leftJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
    .where(and(eq(workOrders.orgId, org.id), inArray(workOrders.status, ["released", "in_progress", "complete", "closed"])))
    .orderBy(asc(workOrders.number));
  if (!jobs.length) return;
  const [steps, shipped] = await Promise.all([
    db.select().from(workOrderOperations).where(and(eq(workOrderOperations.orgId, org.id), inArray(workOrderOperations.workOrderId, jobs.map((j) => j.wo.id)))).orderBy(asc(workOrderOperations.seq)),
    db
      .select({ lineId: shipmentLines.orderLineId, at: sql<Date | null>`min(${shipments.shippedAt})` })
      .from(shipmentLines)
      .innerJoin(shipments, eq(shipments.id, shipmentLines.shipmentId))
      .where(and(eq(shipments.orgId, org.id), eq(shipments.status, "shipped")))
      .groupBy(shipmentLines.orderLineId),
  ]);
  const measured = (plan: typeof first): Measurement[] => plan.checklist.map((c) => ({ name: c.name, value: c.type === "measurement" ? "In tolerance" : c.type === "document" ? "On file" : undefined, pass: true }));
  const rows: (typeof inspections.$inferInsert)[] = [];
  for (const j of jobs) {
    const mine = steps.filter((s) => s.workOrderId === j.wo.id);
    const firstStep = mine.find((s) => !s.outsideVendorId);
    const done = ["complete", "closed"].includes(j.wo.status);
    const shippedAt = j.lineId ? shipped.find((s) => s.lineId === j.lineId)?.at : null;
    const shipDay = shippedAt ? new Date(shippedAt).toISOString().slice(0, 10) : null;
    // A job is started a few days after its order; one for stock about nine days before it is due. Never later than yesterday.
    const started = j.ordered ? addDays(j.ordered, 3) : j.wo.dueDate ? addDays(j.wo.dueDate, -9) : addDays(T, -1);
    const firstDay = [started, shipDay ? addDays(shipDay, -5) : null, addDays(T, -1)].filter((d): d is string => !!d).sort()[0];
    if (firstStep && (firstStep.status === "complete" || done)) {
      rows.push({ orgId: org.id, planId: first.id, stage: "in_process", refType: "wo", refId: j.wo.id, itemId: j.wo.itemId, qtyInspected: first.sampleSize, qtyRejected: 0, result: "pass", measurements: measured(first), inspectedBy: u.floor.id, inspectedAt: at(firstDay, 10), createdAt: at(firstDay, 10) });
    }
    if (done) {
      // The final is signed off the day the parts ship, or the day a stock job was due.
      const finalDay = [shipDay ?? j.wo.dueDate ?? T, T].sort()[0];
      rows.push({ orgId: org.id, planId: final.id, stage: "final", refType: "wo", refId: j.wo.id, itemId: j.wo.itemId, qtyInspected: Math.max(final.sampleSize, Math.min(5, Number(j.wo.qtyComplete))), qtyRejected: 0, result: "pass", measurements: measured(final), inspectedBy: u.owner.id, inspectedAt: at(finalDay, 11), createdAt: at(finalDay, 11) });
      // The finished lot went on the shelf that day, not the day this data was made.
      await db.update(lots).set({ receivedAt: finalDay }).where(and(eq(lots.orgId, org.id), eq(lots.itemId, j.wo.itemId), eq(lots.lotNumber, j.wo.number)));
    }
  }
  for (let i = 0; i < rows.length; i += 200) await db.insert(inspections).values(rows.slice(i, i + 200));
}

/** POs raised before the company's address was typed in are delivered there all the same. */
async function shipTo(db: DbOrTx, orgName: string) {
  const [org] = await db.select().from(orgs).where(eq(orgs.name, orgName));
  const address = org?.settings.company?.address;
  if (org && address) await db.update(purchaseOrders).set({ shipTo: address }).where(and(eq(purchaseOrders.orgId, org.id), isNull(purchaseOrders.shipTo)));
}

export async function seedPaperwork(db: DbOrTx, u: DemoUsers) {
  await shipTo(db, JOB_SHOP);
  await shipTo(db, KITTING);
  await certs(db, JOB_SHOP, u, { leaveNewest: true });
  await certs(db, KITTING, u, { leaveNewest: false });
  await jobInspections(db, u);
}
