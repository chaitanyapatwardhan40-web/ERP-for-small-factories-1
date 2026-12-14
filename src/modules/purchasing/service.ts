import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  attachments,
  inventoryTransactions,
  items,
  lots,
  orgs,
  purchaseOrderLines,
  purchaseOrders,
  receiptLines,
  receipts,
  salesOrderLines,
  salesOrders,
  vendorBillLines,
  vendorBills,
  vendorItems,
  vendorPayments,
  vendors,
  workOrderMaterials,
  workOrderOperations,
  workOrders,
  type AccountSubtype,
  type Address,
} from "@/lib/db/schema";
import { NeedsConfirmation } from "@/lib/errors";
import { nextNumber } from "@/lib/numbering";
import { audit } from "@/lib/audit";
import { addDays, round4 } from "@/lib/money";
import { buyUnit, costPerBuy, costPerStock, qtyWords, toBuy, toStock } from "@/lib/units";
import { moveStock } from "@/modules/inventory/service";
import { postEvent } from "@/modules/books/service";

export class PurchasingError extends Error {}

/** Material kept by lot is about to go on the shelf with no heat or lot number; the receiver may go ahead once asked. */
export class NoLotGiven extends NeedsConfirmation {
  constructor(public skus: string[]) {
    super(
      `${skus.join(", ")} ${skus.length > 1 ? "are" : "is"} kept by lot. With no heat or lot number this stock cannot be traced to its cert, on the job or on a shipment. Type the number from the tag, or receive without one.`,
      "Receive without a lot number",
    );
  }
}
type Actor = { orgId: string; userId: string };

export type PoLineInput = {
  itemId?: string | null;
  lineType?: "item" | "service";
  description?: string | null;
  vendorPartNo?: string | null;
  /** In the unit the part is bought in: bars, spools, boxes. The part's own unit when it has no other. */
  qty: number;
  /** For one of those. */
  unitCost?: number | null;
  /** Outside work: the job step this line is for. */
  workOrderOperationId?: string | null;
  expectedDate?: string | null;
  notes?: string | null;
  expenseSubtype?: AccountSubtype | null;
};

export type PoHeaderInput = {
  vendorId: string;
  orderDate: string;
  expectedDate?: string | null;
  notes?: string | null;
  internalNotes?: string | null;
  workOrderId?: string | null;
  termsDays?: number | null;
  shipVia?: string | null;
  freight?: number | null;
  tax?: number | null;
  shipTo?: Address | null;
  vendorRef?: string | null;
};

export const PO_OPEN_STATUSES = ["sent", "confirmed", "partially_received"] as const;

/** Total of a PO including freight and tax. */
export function poTotal(po: { subtotal: number; freight: number; tax: number }) {
  return round4(Number(po.subtotal) + Number(po.freight) + Number(po.tax));
}

/**
 * Fill in what the form left blank: description from the item, unit cost and
 * vendor part number from the vendor's price list, then the item's last or
 * standard cost. A line for a part is written in the unit the part is bought
 * in, and keeps how many stock units one of those held on the day.
 */
async function resolveLines(db: DbOrTx, actor: Actor, vendorId: string, lines: PoLineInput[], fallbackDate: string | null) {
  const itemIds = lines.map((l) => l.itemId).filter((x): x is string => !!x);
  const [itemRows, priceRows] = await Promise.all([
    itemIds.length ? db.select({ id: items.id, sku: items.sku, name: items.name, uom: items.uom, purchaseUom: items.purchaseUom, purchaseFactor: items.purchaseFactor, lastCost: items.lastCost, standardCost: items.standardCost, ownerCustomerId: items.ownerCustomerId }).from(items).where(and(eq(items.orgId, actor.orgId), inArray(items.id, itemIds))) : Promise.resolve([]),
    itemIds.length ? db.select().from(vendorItems).where(and(eq(vendorItems.orgId, actor.orgId), eq(vendorItems.vendorId, vendorId), inArray(vendorItems.itemId, itemIds))) : Promise.resolve([]),
  ]);
  return lines.map((l, i) => {
    const qty = Number(l.qty);
    if (!(qty > 0)) throw new PurchasingError(`Line ${i + 1}: quantity must be positive`);
    if (l.itemId) {
      const it = itemRows.find((r) => r.id === l.itemId);
      if (!it) throw new PurchasingError(`Item not found on line ${i + 1}`);
      // A customer's own part arrives from the customer; it is never bought.
      if (it.ownerCustomerId) throw new PurchasingError(`Line ${i + 1}: ${it.sku} is supplied by the customer, so it cannot go on a purchase order. Receive it from the customer on the part's page.`);
      const vp = priceRows.find((r) => r.itemId === l.itemId);
      const bought = buyUnit(it);
      // The vendor's price is for the unit bought; the part's own costs are for the unit stocked.
      // Outside work on a made part is priced by the vendor or not at all: the part's own cost is not what the vendor charges.
      const unitCost = l.unitCost != null && Number(l.unitCost) > 0 ? Number(l.unitCost) : Number(vp?.lastCost) || (l.workOrderOperationId ? 0 : costPerBuy(Number(it.lastCost) || Number(it.standardCost) || 0, bought.factor));
      return {
        orgId: actor.orgId,
        lineNo: i + 1,
        itemId: l.itemId,
        lineType: "item" as const,
        description: l.description?.trim() || it.name,
        vendorPartNo: l.vendorPartNo?.trim() || vp?.vendorPartNo || null,
        qty,
        uom: bought.uom,
        stockFactor: bought.factor,
        workOrderOperationId: l.workOrderOperationId ?? null,
        unitCost: round4(unitCost),
        expectedDate: l.expectedDate ?? fallbackDate,
        notes: l.notes?.trim() || null,
        expenseSubtype: null,
      };
    }
    if (!l.description?.trim()) throw new PurchasingError(`Line ${i + 1}: a non-stock line needs a description`);
    return {
      orgId: actor.orgId,
      lineNo: i + 1,
      itemId: null,
      lineType: "service" as const,
      description: l.description.trim(),
      vendorPartNo: l.vendorPartNo?.trim() || null,
      qty,
      uom: null,
      stockFactor: 1,
      workOrderOperationId: l.workOrderOperationId ?? null,
      unitCost: round4(Number(l.unitCost ?? 0)),
      expectedDate: l.expectedDate ?? fallbackDate,
      notes: l.notes?.trim() || null,
      expenseSubtype: l.expenseSubtype ?? "operating_expense",
    };
  });
}

async function loadVendor(db: DbOrTx, actor: Actor, vendorId: string) {
  const [vendor] = await db
    .select()
    .from(vendors)
    .where(and(eq(vendors.id, vendorId), eq(vendors.orgId, actor.orgId)));
  if (!vendor) throw new PurchasingError("Vendor not found");
  return vendor;
}

/**
 * A PO raised from a job is outside work. Each of its lines belongs to one of
 * the job's vendor steps: the step named on the line, else the first step at
 * this vendor that is not finished and that no other open PO already covers.
 */
async function linkOutsideSteps<T extends { lineType: "item" | "service"; workOrderOperationId: string | null }>(db: DbOrTx, actor: Actor, workOrderId: string | null | undefined, vendorId: string, lines: T[], exceptPoId?: string): Promise<T[]> {
  if (!workOrderId) return lines.map((l) => ({ ...l, workOrderOperationId: null }));
  const steps = await db
    .select()
    .from(workOrderOperations)
    .where(and(eq(workOrderOperations.orgId, actor.orgId), eq(workOrderOperations.workOrderId, workOrderId)))
    .orderBy(asc(workOrderOperations.seq));
  const taken = new Set(
    (
      await db
        .select({ opId: purchaseOrderLines.workOrderOperationId, poId: purchaseOrders.id })
        .from(purchaseOrderLines)
        .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
        .where(and(eq(purchaseOrderLines.orgId, actor.orgId), eq(purchaseOrders.workOrderId, workOrderId), ne(purchaseOrders.status, "cancelled")))
    )
      .filter((r) => r.opId && r.poId !== exceptPoId)
      .map((r) => r.opId as string),
  );
  return lines.map((l) => {
    if (l.lineType !== "item") return { ...l, workOrderOperationId: null };
    const named = l.workOrderOperationId ? steps.find((x) => x.id === l.workOrderOperationId) : undefined;
    const step = named ?? steps.find((x) => x.outsideVendorId === vendorId && x.status !== "complete" && !taken.has(x.id));
    if (step) taken.add(step.id);
    return { ...l, workOrderOperationId: step?.id ?? null };
  });
}

/**
 * Send a job's vendor step out: a PO to the step's vendor for the parts, at
 * the step's cost a part, marked sent. The packing slip prints from it, the
 * parts are received back against it, and the cost lands on the job then.
 */
export async function sendOutside(db: DbOrTx, actor: Actor, input: { operationId: string; qty?: number | null; expectedDate?: string | null; unitCost?: number | null; notes?: string | null; orderDate?: string }) {
  const [st] = await db.select().from(workOrderOperations).where(and(eq(workOrderOperations.id, input.operationId), eq(workOrderOperations.orgId, actor.orgId)));
  if (!st) throw new PurchasingError("Step not found");
  if (!st.outsideVendorId) throw new PurchasingError(`${st.name} is not a vendor's step. Set its vendor on the part's routing.`);
  const [job] = await db.select({ wo: workOrders, sku: items.sku, rev: items.revision }).from(workOrders).innerJoin(items, eq(items.id, workOrders.itemId)).where(eq(workOrders.id, st.workOrderId));
  if (!job) throw new PurchasingError("Work order not found");
  if (!["released", "in_progress"].includes(job.wo.status)) throw new PurchasingError(job.wo.status === "planned" ? `Release ${job.wo.number} first.` : `${job.wo.number} is ${job.wo.status}.`);
  const [already] = await db
    .select({ number: purchaseOrders.number })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .where(and(eq(purchaseOrderLines.orgId, actor.orgId), eq(purchaseOrderLines.workOrderOperationId, st.id), ne(purchaseOrders.status, "cancelled")));
  if (already) throw new PurchasingError(`${already.number} already covers ${st.name}. Open it to send more or to receive the parts back.`);
  const qty = Number(input.qty ?? 0) > 0 ? Number(input.qty) : round4(Number(job.wo.qty) - Number(job.wo.qtyScrap));
  const po = await createPurchaseOrder(db, actor, {
    vendorId: st.outsideVendorId,
    orderDate: input.orderDate ?? new Date().toISOString().slice(0, 10),
    expectedDate: input.expectedDate ?? null,
    workOrderId: job.wo.id,
    notes: input.notes?.trim() || `${st.name}, ${job.sku}${job.rev ? ` rev ${job.rev}` : ""}. Certificate of conformance with the parts.`,
    lines: [{ itemId: job.wo.itemId, description: `${st.name}: ${job.sku}`, qty, unitCost: input.unitCost != null && Number(input.unitCost) >= 0 ? Number(input.unitCost) : Number(st.outsideCostPerUnit), workOrderOperationId: st.id }],
  });
  await setPoStatus(db, actor, po.id, "sent");
  return { ...po, status: "sent" as const };
}

/** A job's vendor step goes out when its PO does: the step is under way, and so is the job. */
async function stepsOut(db: DbOrTx, actor: Actor, poId: string) {
  const rows = await db
    .select({ opId: purchaseOrderLines.workOrderOperationId })
    .from(purchaseOrderLines)
    .where(and(eq(purchaseOrderLines.orgId, actor.orgId), eq(purchaseOrderLines.poId, poId)));
  const ids = rows.map((r) => r.opId).filter((x): x is string => !!x);
  if (!ids.length) return;
  const steps = await db.select().from(workOrderOperations).where(and(eq(workOrderOperations.orgId, actor.orgId), inArray(workOrderOperations.id, ids)));
  for (const st of steps) {
    if (st.status === "pending") await db.update(workOrderOperations).set({ status: "in_progress", updatedAt: new Date() }).where(eq(workOrderOperations.id, st.id));
    await db
      .update(workOrders)
      .set({ status: "in_progress", updatedAt: new Date() })
      .where(and(eq(workOrders.id, st.workOrderId), eq(workOrders.status, "released")));
  }
}

/** The shop's own address, used as the default ship-to on a PO. */
export async function companyShipTo(db: DbOrTx, orgId: string): Promise<Address | null> {
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  return org?.settings.company?.address ?? null;
}

export async function createPurchaseOrder(db: DbOrTx, actor: Actor, input: PoHeaderInput & { lines: PoLineInput[] }) {
  if (!input.lines.length) throw new PurchasingError("A PO needs at least one line");
  const vendor = await loadVendor(db, actor, input.vendorId);
  const expected = input.expectedDate ?? addDays(input.orderDate, vendor.leadTimeDays);
  const lines = await linkOutsideSteps(db, actor, input.workOrderId, vendor.id, await resolveLines(db, actor, vendor.id, input.lines, expected));
  const number = await nextNumber(db, actor.orgId, "po");
  const subtotal = round4(lines.reduce((s, l) => s + l.qty * l.unitCost, 0));
  const [po] = await db
    .insert(purchaseOrders)
    .values({
      orgId: actor.orgId,
      number,
      vendorId: vendor.id,
      orderDate: input.orderDate,
      expectedDate: expected,
      notes: input.notes ?? null,
      internalNotes: input.internalNotes ?? null,
      workOrderId: input.workOrderId ?? null,
      termsDays: input.termsDays ?? vendor.termsDays,
      shipVia: input.shipVia ?? vendor.shipVia ?? null,
      freight: round4(Number(input.freight ?? 0)),
      tax: round4(Number(input.tax ?? 0)),
      shipTo: input.shipTo ?? (await companyShipTo(db, actor.orgId)),
      vendorRef: input.vendorRef ?? null,
      buyerId: actor.userId,
      subtotal,
    })
    .returning();
  await db.insert(purchaseOrderLines).values(lines.map((l) => ({ ...l, poId: po.id })));
  await audit(db, { ...actor, action: "po.create", entityType: "po", entityId: po.id });
  return po;
}

/**
 * Edit a PO that has not been received against. A sent PO gets a new
 * revision number so the vendor can tell the copies apart.
 */
export async function updatePurchaseOrder(db: DbOrTx, actor: Actor, poId: string, input: PoHeaderInput & { lines: PoLineInput[] }) {
  const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.orgId, actor.orgId)));
  if (!po) throw new PurchasingError("PO not found");
  if (!["draft", "sent", "confirmed"].includes(po.status)) throw new PurchasingError(`A ${po.status.replaceAll("_", " ")} PO cannot be edited`);
  const existing = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
  if (existing.some((l) => Number(l.qtyReceived) > 0 || Number(l.qtyBilled) > 0)) throw new PurchasingError("Lines have been received or billed; close the PO and raise a new one instead");
  if (!input.lines.length) throw new PurchasingError("A PO needs at least one line");
  const vendor = await loadVendor(db, actor, input.vendorId);
  const expected = input.expectedDate ?? po.expectedDate ?? addDays(input.orderDate, vendor.leadTimeDays);
  // A line keeps the job step it was for, by its place on the PO.
  const before = [...existing].sort((a, b) => a.lineNo - b.lineNo);
  const resolved = (await resolveLines(db, actor, vendor.id, input.lines, expected)).map((l, i) => ({ ...l, workOrderOperationId: l.workOrderOperationId ?? before[i]?.workOrderOperationId ?? null }));
  const lines = await linkOutsideSteps(db, actor, po.workOrderId, vendor.id, resolved, po.id);
  const subtotal = round4(lines.reduce((s, l) => s + l.qty * l.unitCost, 0));
  await db.delete(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
  await db.insert(purchaseOrderLines).values(lines.map((l) => ({ ...l, poId: po.id })));
  await db
    .update(purchaseOrders)
    .set({
      vendorId: vendor.id,
      orderDate: input.orderDate,
      expectedDate: expected,
      notes: input.notes ?? null,
      internalNotes: input.internalNotes ?? null,
      termsDays: input.termsDays ?? po.termsDays,
      shipVia: input.shipVia ?? null,
      freight: round4(Number(input.freight ?? 0)),
      tax: round4(Number(input.tax ?? 0)),
      shipTo: input.shipTo ?? po.shipTo,
      vendorRef: input.vendorRef ?? po.vendorRef,
      subtotal,
      revision: po.status === "draft" ? po.revision : po.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(purchaseOrders.id, po.id));
  await audit(db, { ...actor, action: "po.update", entityType: "po", entityId: po.id, data: { revision: po.status === "draft" ? po.revision : po.revision + 1 } });
  return po;
}

export async function setPoStatus(
  db: DbOrTx,
  actor: Actor,
  poId: string,
  status: "sent" | "confirmed" | "cancelled" | "closed",
  extra: { confirmedDate?: string; vendorRef?: string; reason?: string } = {},
) {
  const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.orgId, actor.orgId)));
  if (!po) throw new PurchasingError("PO not found");
  if (status === "cancelled" && ["partially_received", "received", "closed"].includes(po.status)) {
    throw new PurchasingError("Received POs cannot be cancelled; close them short instead");
  }
  if (status === "closed" && ["draft", "cancelled"].includes(po.status)) throw new PurchasingError("Only sent or received POs can be closed");
  const now = new Date();
  await db
    .update(purchaseOrders)
    .set({
      status,
      confirmedDate: extra.confirmedDate ?? po.confirmedDate,
      vendorRef: extra.vendorRef ?? po.vendorRef,
      sentAt: status === "sent" ? now : po.sentAt,
      closedAt: status === "closed" || status === "cancelled" ? now : po.closedAt,
      cancelReason: extra.reason ?? po.cancelReason,
      updatedAt: now,
    })
    .where(eq(purchaseOrders.id, poId));
  if (status === "sent") await stepsOut(db, actor, poId);
  if (status === "closed" || status === "cancelled") {
    // Whatever was not received is cancelled, so it stops counting as on order.
    await db
      .update(purchaseOrderLines)
      .set({ qtyCancelled: sql`greatest(${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived}, 0)`, updatedAt: now })
      .where(eq(purchaseOrderLines.poId, poId));
  }
  await audit(db, { ...actor, action: `po.${status}`, entityType: "po", entityId: poId, data: extra.reason ? { reason: extra.reason } : undefined });
}

/**
 * Remove a PO nothing has happened on: nothing received, nothing billed.
 * Once goods or bills exist the PO is cancelled or closed short so the paper
 * trail stays; the audit log keeps the number either way.
 */
export async function deletePurchaseOrder(db: DbOrTx, actor: Actor, poId: string) {
  const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.orgId, actor.orgId)));
  if (!po) throw new PurchasingError("PO not found");
  if (["partially_received", "received", "closed"].includes(po.status)) {
    throw new PurchasingError(`${po.number} is ${po.status.replaceAll("_", " ")}. Close it instead of deleting`);
  }
  const [rc] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(receipts).where(eq(receipts.poId, poId));
  if (rc?.n) throw new PurchasingError(`${po.number} has receipts against it and cannot be deleted`);
  const [bc] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(vendorBills).where(eq(vendorBills.poId, poId));
  if (bc?.n) throw new PurchasingError(`${po.number} has bills against it and cannot be deleted`);
  await db.delete(attachments).where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, "po"), eq(attachments.entityId, poId)));
  await db.delete(purchaseOrders).where(eq(purchaseOrders.id, poId));
  await audit(db, { ...actor, action: "po.delete", entityType: "po", entityId: poId, data: { number: po.number, vendorId: po.vendorId, status: po.status } });
  return po;
}

/** The lot-tracked parts among these receiving lines that have a quantity and no heat or lot number. Outside work is not stock, so it has none. */
export async function linesWithoutLot(db: DbOrTx, orgId: string, poId: string, lines: { poLineId: string; qty: number; lotNumber?: string | null }[]): Promise<string[]> {
  const open = lines.filter((l) => Number(l.qty) > 0 && !l.lotNumber?.trim());
  if (!open.length) return [];
  const rows = await db
    .select({ id: purchaseOrderLines.id, sku: items.sku, tracked: items.trackLots, outside: purchaseOrders.workOrderId })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .innerJoin(items, eq(items.id, purchaseOrderLines.itemId))
    .where(and(eq(purchaseOrderLines.orgId, orgId), eq(purchaseOrderLines.poId, poId), inArray(purchaseOrderLines.id, open.map((l) => l.poLineId))));
  return [...new Set(rows.filter((r) => r.tracked && !r.outside).map((r) => r.sku))];
}

/** A file already in storage: the mill cert or the vendor's cert that came with the goods. */
export type CertFile = { key: string; size: number; filename: string; mime: string };
/** `qty` is in the unit the PO line is written in. */
export type ReceiveLine = { poLineId: string; qty: number; lotNumber?: string | null; locationId: string; cert?: CertFile | null };

/**
 * Receive goods against a PO. Each line becomes an inventory receipt valued at
 * the PO cost and posts Inventory / Accrued purchases. A line bought in one
 * unit and stocked in another goes to the shelf in the stock unit: five bars
 * of 144 in arrive as 720 in. A heat or lot number given at the dock gets a
 * lot record, and the cert that came with it is kept on that record.
 * Outside-processing POs (raised from a work order) post straight to WIP
 * instead and report the job's vendor step as back. Service lines are never
 * received; they are billed.
 */
export async function receivePurchaseOrder(
  db: DbOrTx,
  actor: Actor,
  input: { poId: string; receivedAt?: Date; packingSlip?: string | null; notes?: string | null; lines: ReceiveLine[] },
) {
  const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, input.poId), eq(purchaseOrders.orgId, actor.orgId)));
  if (!po) throw new PurchasingError("PO not found");
  if (["draft", "cancelled", "closed"].includes(po.status)) throw new PurchasingError(`PO is ${po.status}; send it first`);
  const lines = input.lines.filter((l) => Number(l.qty) > 0);
  if (!lines.length) throw new PurchasingError("Nothing to receive");
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const tolerance = Number(org?.settings.overReceiptPct ?? 0) / 100;
  const poLines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
  const number = await nextNumber(db, actor.orgId, "receipt");
  const receivedAt = input.receivedAt ?? new Date();
  const date = receivedAt.toISOString().slice(0, 10);
  const [receipt] = await db
    .insert(receipts)
    .values({ orgId: actor.orgId, number, poId: po.id, receivedAt, receivedBy: actor.userId, packingSlip: input.packingSlip ?? null, notes: input.notes ?? null })
    .returning();

  for (const l of lines) {
    const pl = poLines.find((p) => p.id === l.poLineId);
    if (!pl) throw new PurchasingError("PO line not found");
    if (pl.lineType !== "item" || !pl.itemId) throw new PurchasingError(`Line ${pl.lineNo} is a service line; it is billed, not received`);
    const remaining = Number(pl.qty) - Number(pl.qtyReceived) - Number(pl.qtyCancelled);
    const allowed = remaining * (1 + tolerance);
    if (Number(l.qty) > allowed + 1e-9) {
      throw new PurchasingError(`Line ${pl.lineNo}: only ${round4(remaining)} left to receive${tolerance ? ` (${org?.settings.overReceiptPct}% over-receipt allowed)` : ""}`);
    }
    const lot = l.lotNumber?.trim() || null;
    await db.insert(receiptLines).values({
      orgId: actor.orgId,
      receiptId: receipt.id,
      poLineId: pl.id,
      itemId: pl.itemId,
      qty: Number(l.qty),
      unitCost: Number(pl.unitCost),
      lotNumber: po.workOrderId ? null : lot,
      locationId: l.locationId,
    });
    const keep = (entityType: string, entityId: string, f: CertFile, note: string) =>
      db.insert(attachments).values({ orgId: actor.orgId, entityType, entityId, filename: f.filename, mime: f.mime, size: f.size, storageKey: f.key, kind: "cert", note, uploadedBy: actor.userId });
    // What the PO says the goods cost, to the cent: the bill clears exactly this.
    const poValue = round4(Number(l.qty) * Number(pl.unitCost));
    if (po.workOrderId) {
      // Outside processing: the value goes to WIP, no stock movement of the service.
      await postEvent(db, { orgId: actor.orgId, event: "production.outside", amount: poValue, date, memo: `${po.number} outside processing`, sourceType: "receipt", sourceId: receipt.id });
      await db
        .update(workOrders)
        .set({ outsideCost: sql`${workOrders.outsideCost} + ${poValue}`, updatedAt: new Date() })
        .where(eq(workOrders.id, po.workOrderId));
      // The parts are back: the job's vendor step has that many done, and is finished when the line is.
      if (pl.workOrderOperationId) {
        const [st] = await db.select().from(workOrderOperations).where(and(eq(workOrderOperations.id, pl.workOrderOperationId), eq(workOrderOperations.orgId, actor.orgId)));
        if (st) {
          const allBack = Number(pl.qtyReceived) + Number(l.qty) + Number(pl.qtyCancelled) >= Number(pl.qty) - 1e-9;
          await db
            .update(workOrderOperations)
            .set({ qtyComplete: round4(Number(st.qtyComplete) + Number(l.qty)), status: allBack ? "complete" : "in_progress", updatedAt: new Date() })
            .where(eq(workOrderOperations.id, st.id));
        }
      }
      if (l.cert) await keep("receipt", receipt.id, l.cert, pl.description);
    } else {
      const factor = Number(pl.stockFactor) || 1;
      const moved = await moveStock(db, {
        orgId: actor.orgId,
        userId: actor.userId,
        itemId: pl.itemId,
        locationId: l.locationId,
        qty: toStock(Number(l.qty), factor),
        unitCost: costPerStock(Number(pl.unitCost), factor),
        type: "receipt",
        lotNumber: lot,
        refType: "receipt",
        refId: receipt.id,
        memo: `${po.number} line ${pl.lineNo}`,
        date,
        glEvent: "purchase.receipt",
      });
      // A price per bar restated per inch leaves cents over. They are posted, never dropped:
      // stock stays worth what its movements say, and accrued purchases what the PO says.
      const over = round4(moved.value - poValue);
      const rounding = { orgId: actor.orgId, event: "purchase.unit_rounding", date, memo: `${po.number} line ${pl.lineNo}: ${pl.uom ?? "unit"} to stock unit`, sourceType: "receipt", sourceId: receipt.id };
      if (over > 0) await postEvent(db, { ...rounding, amount: over });
      if (over < 0) await postEvent(db, { ...rounding, amount: -over, debitSubtype: "cogs", creditSubtype: "accrued_purchases" });
      if (lot) {
        // The lot record remembers who it came from and on which receipt, the first time it comes in.
        const [rec] = await db.select().from(lots).where(and(eq(lots.orgId, actor.orgId), eq(lots.itemId, pl.itemId), eq(lots.lotNumber, lot)));
        if (rec) {
          if (!rec.receiptId) await db.update(lots).set({ receiptId: receipt.id, vendorId: po.vendorId, updatedAt: new Date() }).where(eq(lots.id, rec.id));
          if (l.cert) await keep("lot", rec.id, l.cert, `${lot} from ${po.number}`);
        }
      } else if (l.cert) await keep("receipt", receipt.id, l.cert, pl.description);
    }
    await db
      .update(purchaseOrderLines)
      .set({ qtyReceived: round4(Number(pl.qtyReceived) + Number(l.qty)), updatedAt: new Date() })
      .where(eq(purchaseOrderLines.id, pl.id));
    // Keep the vendor's price list current.
    await db
      .insert(vendorItems)
      .values({ orgId: actor.orgId, vendorId: po.vendorId, itemId: pl.itemId, vendorPartNo: pl.vendorPartNo, lastCost: Number(pl.unitCost), lastPurchasedAt: date })
      .onConflictDoUpdate({
        target: [vendorItems.orgId, vendorItems.vendorId, vendorItems.itemId],
        set: { lastCost: Number(pl.unitCost), lastPurchasedAt: date, vendorPartNo: sql`coalesce(${pl.vendorPartNo}, ${vendorItems.vendorPartNo})`, updatedAt: new Date() },
      });
  }
  const after = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
  const allReceived = after.filter((p) => p.lineType === "item").every((p) => Number(p.qtyReceived) + Number(p.qtyCancelled) >= Number(p.qty) - 1e-9);
  await db
    .update(purchaseOrders)
    .set({ status: allReceived ? "received" : "partially_received", updatedAt: new Date() })
    .where(eq(purchaseOrders.id, po.id));
  await audit(db, { ...actor, action: "po.receive", entityType: "po", entityId: po.id, data: { receiptId: receipt.id } });
  return { ...receipt, outside: !!po.workOrderId };
}

/**
 * Bill a PO: received-and-unbilled item lines clear accrued purchases;
 * service lines and freight/tax post to expense. One PO can be billed
 * several times as partial deliveries arrive.
 *
 * With `lines`, the bill is what the vendor's own bill says: those PO lines
 * only, at the quantities and prices given. Goods still clear accrued
 * purchases at the PO price, and the difference to what was billed posts as
 * a price variance. `extras` are charges on the bill that are on no PO line
 * (a fuel surcharge, a pallet fee), posted to expense.
 */
export async function createBillFromPo(
  db: DbOrTx,
  actor: Actor,
  input: {
    poId: string;
    billDate: string;
    dueDate?: string | null;
    vendorRef?: string | null;
    tax?: number;
    freight?: number;
    notes?: string | null;
    lines?: { poLineId: string; qty: number; unitCost: number }[];
    extras?: { description: string; amount: number; expenseSubtype?: AccountSubtype }[];
  },
) {
  const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, input.poId), eq(purchaseOrders.orgId, actor.orgId)));
  if (!po) throw new PurchasingError("PO not found");
  const [vendor] = await db.select().from(vendors).where(eq(vendors.id, po.vendorId));
  const poLines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id)).orderBy(asc(purchaseOrderLines.lineNo));
  const openQty = (l: (typeof poLines)[number]) => round4(l.lineType === "item" ? Number(l.qtyReceived) - Number(l.qtyBilled) : Number(l.qty) - Number(l.qtyBilled));
  type Billed = { l: (typeof poLines)[number]; qty: number; unitCost: number };
  let billed: Billed[];
  if (input.lines) {
    billed = [];
    const seen = new Set<string>();
    for (const want of input.lines) {
      const l = poLines.find((p) => p.id === want.poLineId);
      if (!l) throw new PurchasingError("A billed line is not on this PO");
      if (seen.has(l.id)) throw new PurchasingError(`Line ${l.lineNo} (${l.description}) is on the bill twice: put it on one line.`);
      seen.add(l.id);
      const qty = round4(Number(want.qty));
      if (qty <= 0) continue;
      if (qty > openQty(l) + 1e-9)
        throw new PurchasingError(`Line ${l.lineNo} (${l.description}): the bill is for ${qty}, and ${openQty(l)} ${l.lineType === "item" ? "is received and not billed" : "is ordered and not billed"}. Receive the rest first, or bill ${openQty(l)}.`);
      if (Number(want.unitCost) < 0) throw new PurchasingError("A price on the bill is below zero");
      billed.push({ l, qty, unitCost: round4(Number(want.unitCost)) });
    }
  } else {
    billed = poLines.filter((l) => (l.lineType === "item" || l.lineType === "service") && openQty(l) > 1e-9).map((l) => ({ l, qty: openQty(l), unitCost: Number(l.unitCost) }));
  }
  const extras = (input.extras ?? []).map((e) => ({ ...e, amount: round4(Number(e.amount)) })).filter((e) => e.amount !== 0);
  const tax = round4(Number(input.tax ?? 0));
  const freight = round4(Number(input.freight ?? 0));
  if (!billed.length && !extras.length && tax <= 0 && freight <= 0) throw new PurchasingError("Nothing received and unbilled on this PO");
  const number = await nextNumber(db, actor.orgId, "bill");
  const goods = billed.filter((b) => b.l.lineType === "item");
  const services = billed.filter((b) => b.l.lineType === "service");
  const itemsAtPo = round4(goods.reduce((s, b) => s + b.qty * Number(b.l.unitCost), 0));
  const variance = round4(goods.reduce((s, b) => s + b.qty * (b.unitCost - Number(b.l.unitCost)), 0));
  const subtotal = round4(billed.reduce((s, b) => s + b.qty * b.unitCost, 0) + extras.reduce((s, e) => s + e.amount, 0));
  const [bill] = await db
    .insert(vendorBills)
    .values({
      orgId: actor.orgId,
      number,
      vendorId: po.vendorId,
      poId: po.id,
      vendorRef: input.vendorRef ?? null,
      status: "approved",
      billDate: input.billDate,
      dueDate: input.dueDate ?? addDays(input.billDate, po.termsDays ?? vendor?.termsDays ?? 30),
      subtotal,
      tax,
      freight,
      total: round4(subtotal + tax + freight),
      notes: input.notes ?? null,
    })
    .returning();
  for (const b of billed) {
    await db.insert(vendorBillLines).values({
      orgId: actor.orgId,
      billId: bill.id,
      poLineId: b.l.id,
      itemId: b.l.itemId,
      description: b.l.description,
      qty: b.qty,
      unitCost: b.unitCost,
      amount: round4(b.qty * b.unitCost),
    });
    await db.update(purchaseOrderLines).set({ qtyBilled: round4(Number(b.l.qtyBilled) + b.qty), updatedAt: new Date() }).where(eq(purchaseOrderLines.id, b.l.id));
  }
  for (const e of extras) await db.insert(vendorBillLines).values({ orgId: actor.orgId, billId: bill.id, description: e.description, qty: 1, unitCost: e.amount, amount: e.amount });
  if (itemsAtPo > 0) {
    await postEvent(db, { orgId: actor.orgId, event: "purchase.bill", amount: itemsAtPo, date: input.billDate, memo: `${bill.number} ${vendor?.name ?? ""}`, sourceType: "bill", sourceId: bill.id });
  }
  // Billed above the PO price: the difference is a cost of the goods; below it, the reverse.
  if (variance > 0) await postEvent(db, { orgId: actor.orgId, event: "purchase.price_variance", amount: variance, date: input.billDate, memo: `${bill.number} billed above the PO price`, sourceType: "bill", sourceId: bill.id });
  if (variance < 0)
    await postEvent(db, { orgId: actor.orgId, event: "purchase.price_variance", amount: -variance, date: input.billDate, memo: `${bill.number} billed below the PO price`, sourceType: "bill", sourceId: bill.id, debitSubtype: "accounts_payable", creditSubtype: "cogs" });
  for (const b of services) {
    const amount = round4(b.qty * b.unitCost);
    if (amount <= 0) continue;
    await postEvent(db, { orgId: actor.orgId, event: "purchase.expense_bill", amount, date: input.billDate, memo: `${bill.number} ${b.l.description}`, sourceType: "bill", sourceId: bill.id, debitSubtype: (b.l.expenseSubtype as AccountSubtype | null) ?? "operating_expense" });
  }
  for (const e of extras) {
    if (e.amount > 0) await postEvent(db, { orgId: actor.orgId, event: "purchase.expense_bill", amount: e.amount, date: input.billDate, memo: `${bill.number} ${e.description}`, sourceType: "bill", sourceId: bill.id, debitSubtype: e.expenseSubtype ?? "operating_expense" });
    else await postEvent(db, { orgId: actor.orgId, event: "purchase.expense_bill", amount: -e.amount, date: input.billDate, memo: `${bill.number} ${e.description}`, sourceType: "bill", sourceId: bill.id, debitSubtype: "accounts_payable", creditSubtype: e.expenseSubtype ?? "operating_expense" });
  }
  if (tax > 0) {
    await postEvent(db, { orgId: actor.orgId, event: "purchase.expense_bill", amount: tax, date: input.billDate, memo: `${bill.number} tax`, sourceType: "bill", sourceId: bill.id });
  }
  if (freight > 0) {
    await postEvent(db, { orgId: actor.orgId, event: "purchase.expense_bill", amount: freight, date: input.billDate, memo: `${bill.number} freight in`, sourceType: "bill", sourceId: bill.id, debitSubtype: "cogs" });
  }
  await audit(db, { ...actor, action: "bill.create", entityType: "bill", entityId: bill.id, data: variance ? { priceVariance: variance } : undefined });
  return bill;
}

/** A bill with no PO: rent, utilities, tooling. Posts expense / AP. */
export async function createExpenseBill(
  db: DbOrTx,
  actor: Actor,
  input: {
    vendorId: string;
    billDate: string;
    dueDate?: string | null;
    vendorRef?: string | null;
    description: string;
    amount: number;
    expenseSubtype?: AccountSubtype;
    notes?: string | null;
    /** The bill's own lines, when there are several; they add up to `amount`. */
    lines?: { description: string; qty: number; unitCost: number }[];
  },
) {
  const vendor = await loadVendor(db, actor, input.vendorId);
  const amount = round4(Number(input.amount));
  if (amount <= 0) throw new PurchasingError("Amount must be positive");
  if (input.lines?.length && Math.abs(round4(input.lines.reduce((s, l) => s + l.qty * l.unitCost, 0)) - amount) > 0.01) throw new PurchasingError("The lines do not add up to the amount");
  const number = await nextNumber(db, actor.orgId, "bill");
  const [bill] = await db
    .insert(vendorBills)
    .values({
      orgId: actor.orgId,
      number,
      vendorId: vendor.id,
      vendorRef: input.vendorRef ?? null,
      status: "approved",
      billDate: input.billDate,
      dueDate: input.dueDate ?? addDays(input.billDate, vendor.termsDays),
      subtotal: amount,
      total: amount,
      expenseSubtype: input.expenseSubtype ?? "operating_expense",
      notes: input.notes ?? null,
    })
    .returning();
  if (input.lines?.length) {
    for (const l of input.lines) await db.insert(vendorBillLines).values({ orgId: actor.orgId, billId: bill.id, description: l.description, qty: round4(l.qty), unitCost: round4(l.unitCost), amount: round4(l.qty * l.unitCost) });
  } else await db.insert(vendorBillLines).values({ orgId: actor.orgId, billId: bill.id, description: input.description, qty: 1, unitCost: amount, amount });
  await postEvent(db, {
    orgId: actor.orgId,
    event: "purchase.expense_bill",
    amount,
    date: input.billDate,
    memo: `${bill.number} ${input.description}`,
    sourceType: "bill",
    sourceId: bill.id,
    debitSubtype: input.expenseSubtype ?? "operating_expense",
  });
  await audit(db, { ...actor, action: "bill.create", entityType: "bill", entityId: bill.id });
  return bill;
}

export async function payBill(
  db: DbOrTx,
  actor: Actor,
  input: { billId: string; amount: number; paidAt: string; method?: "check" | "ach" | "card" | "cash" | "other"; reference?: string | null },
) {
  const [bill] = await db.select().from(vendorBills).where(and(eq(vendorBills.id, input.billId), eq(vendorBills.orgId, actor.orgId)));
  if (!bill) throw new PurchasingError("Bill not found");
  if (bill.status === "void") throw new PurchasingError("Bill is void");
  const amount = round4(Number(input.amount));
  const open = round4(Number(bill.total) - Number(bill.amountPaid));
  if (amount <= 0 || amount > open + 1e-9) throw new PurchasingError(`Payment must be between 0 and ${open}`);
  const number = await nextNumber(db, actor.orgId, "vpayment");
  const [pay] = await db
    .insert(vendorPayments)
    .values({ orgId: actor.orgId, number, vendorId: bill.vendorId, billId: bill.id, amount, paidAt: input.paidAt, method: input.method ?? "check", reference: input.reference ?? null })
    .returning();
  await postEvent(db, { orgId: actor.orgId, event: "purchase.payment", amount, date: input.paidAt, memo: `${pay.number} for ${bill.number}`, sourceType: "vendor_payment", sourceId: pay.id });
  const paid = round4(Number(bill.amountPaid) + amount);
  await db
    .update(vendorBills)
    .set({ amountPaid: paid, status: paid >= Number(bill.total) - 1e-9 ? "paid" : bill.status, updatedAt: new Date() })
    .where(eq(vendorBills.id, bill.id));
  await audit(db, { ...actor, action: "bill.pay", entityType: "bill", entityId: bill.id, data: { paymentId: pay.id, amount } });
  return pay;
}

/** Void an unpaid bill: reverses its postings. */
export async function voidBill(db: DbOrTx, actor: Actor, billId: string, reason: string) {
  const [bill] = await db.select().from(vendorBills).where(and(eq(vendorBills.id, billId), eq(vendorBills.orgId, actor.orgId)));
  if (!bill) throw new PurchasingError("Bill not found");
  if (Number(bill.amountPaid) > 0) throw new PurchasingError("A bill with payments cannot be voided");
  if (bill.status === "void") return bill;
  const { reverseSource } = await import("@/modules/books/service");
  await reverseSource(db, actor, "bill", bill.id, `Void ${bill.number}: ${reason}`);
  const lines = await db.select().from(vendorBillLines).where(eq(vendorBillLines.billId, bill.id));
  for (const l of lines) {
    if (l.poLineId) await db.update(purchaseOrderLines).set({ qtyBilled: sql`greatest(${purchaseOrderLines.qtyBilled} - ${Number(l.qty)}, 0)` }).where(eq(purchaseOrderLines.id, l.poLineId));
  }
  await db.update(vendorBills).set({ status: "void", notes: [bill.notes, `Void: ${reason}`].filter(Boolean).join("\n"), updatedAt: new Date() }).where(eq(vendorBills.id, bill.id));
  await audit(db, { ...actor, action: "bill.void", entityType: "bill", entityId: bill.id, data: { reason } });
  return bill;
}

export async function listPurchaseOrders(db: DbOrTx, orgId: string, filter: { status?: string; vendorId?: string; q?: string } = {}) {
  const conds = [eq(purchaseOrders.orgId, orgId)];
  if (filter.status === "open") conds.push(inArray(purchaseOrders.status, [...PO_OPEN_STATUSES]));
  else if (filter.status) conds.push(eq(purchaseOrders.status, filter.status as (typeof purchaseOrders.$inferSelect)["status"]));
  if (filter.vendorId) conds.push(eq(purchaseOrders.vendorId, filter.vendorId));
  if (filter.q) conds.push(or(ilike(purchaseOrders.number, `%${filter.q}%`), ilike(vendors.name, `%${filter.q}%`), ilike(purchaseOrders.vendorRef, `%${filter.q}%`))!);
  return db
    .select({
      id: purchaseOrders.id,
      number: purchaseOrders.number,
      status: purchaseOrders.status,
      orderDate: purchaseOrders.orderDate,
      expectedDate: purchaseOrders.expectedDate,
      confirmedDate: purchaseOrders.confirmedDate,
      subtotal: purchaseOrders.subtotal,
      freight: purchaseOrders.freight,
      tax: purchaseOrders.tax,
      vendorName: vendors.name,
      vendorId: vendors.id,
      workOrderId: purchaseOrders.workOrderId,
      vendorRef: purchaseOrders.vendorRef,
    })
    .from(purchaseOrders)
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .where(and(...conds))
    .orderBy(desc(purchaseOrders.orderDate), desc(purchaseOrders.number));
}

/** Receiving log: every receipt line, newest first. */
export async function listReceipts(db: DbOrTx, orgId: string, limit = 200) {
  return db
    .select({
      receiptId: receipts.id,
      number: receipts.number,
      receivedAt: receipts.receivedAt,
      packingSlip: receipts.packingSlip,
      poId: purchaseOrders.id,
      poNumber: purchaseOrders.number,
      vendorName: vendors.name,
      sku: items.sku,
      itemName: items.name,
      qty: receiptLines.qty,
      // The unit the line was bought in; the part's own when the PO is older than purchase units.
      uom: sql<string>`coalesce(${purchaseOrderLines.uom}, ${items.uom})`,
      unitCost: receiptLines.unitCost,
      lotNumber: receiptLines.lotNumber,
      lotId: lots.id,
      inspectionStatus: receiptLines.inspectionStatus,
    })
    .from(receiptLines)
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, receipts.poId))
    .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, receiptLines.poLineId))
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .innerJoin(items, eq(items.id, receiptLines.itemId))
    .leftJoin(lots, and(eq(lots.orgId, receiptLines.orgId), eq(lots.itemId, receiptLines.itemId), eq(lots.lotNumber, receiptLines.lotNumber)))
    .where(eq(receipts.orgId, orgId))
    .orderBy(desc(receipts.receivedAt))
    .limit(limit);
}

// --- Vendor price list --------------------------------------------------------

export async function vendorPriceList(db: DbOrTx, orgId: string, vendorId: string) {
  return db
    .select({ vi: vendorItems, sku: items.sku, name: items.name, standardCost: items.standardCost, uom: items.uom, purchaseUom: items.purchaseUom, purchaseFactor: items.purchaseFactor })
    .from(vendorItems)
    .innerJoin(items, eq(items.id, vendorItems.itemId))
    .where(and(eq(vendorItems.orgId, orgId), eq(vendorItems.vendorId, vendorId)))
    .orderBy(asc(items.sku));
}

export async function vendorsForItem(db: DbOrTx, orgId: string, itemId: string) {
  return db
    .select({ vi: vendorItems, vendorName: vendors.name, vendorId: vendors.id, vendorLead: vendors.leadTimeDays })
    .from(vendorItems)
    .innerJoin(vendors, eq(vendors.id, vendorItems.vendorId))
    .where(and(eq(vendorItems.orgId, orgId), eq(vendorItems.itemId, itemId)))
    .orderBy(desc(vendorItems.preferred), asc(vendorItems.lastCost));
}

export async function upsertVendorItem(
  db: DbOrTx,
  actor: Actor,
  input: { vendorId: string; itemId: string; vendorPartNo?: string | null; lastCost?: number | null; leadTimeDays?: number | null; minQty?: number | null; preferred?: boolean },
) {
  await loadVendor(db, actor, input.vendorId);
  const [it] = await db.select({ id: items.id }).from(items).where(and(eq(items.id, input.itemId), eq(items.orgId, actor.orgId)));
  if (!it) throw new PurchasingError("Item not found");
  const values = {
    vendorPartNo: input.vendorPartNo?.trim() || null,
    lastCost: round4(Number(input.lastCost ?? 0)),
    leadTimeDays: input.leadTimeDays ?? null,
    minQty: Number(input.minQty ?? 0),
    preferred: !!input.preferred,
  };
  const [row] = await db
    .insert(vendorItems)
    .values({ orgId: actor.orgId, vendorId: input.vendorId, itemId: input.itemId, ...values })
    .onConflictDoUpdate({ target: [vendorItems.orgId, vendorItems.vendorId, vendorItems.itemId], set: { ...values, updatedAt: new Date() } })
    .returning();
  if (input.preferred) {
    await db.update(vendorItems).set({ preferred: false }).where(and(eq(vendorItems.orgId, actor.orgId), eq(vendorItems.itemId, input.itemId), ne(vendorItems.id, row.id)));
    await db.update(items).set({ preferredVendorId: input.vendorId, updatedAt: new Date() }).where(eq(items.id, input.itemId));
  }
  return row;
}

export async function deleteVendorItem(db: DbOrTx, actor: Actor, id: string) {
  await db.delete(vendorItems).where(and(eq(vendorItems.id, id), eq(vendorItems.orgId, actor.orgId)));
}

/** Plain-text email body for sending a PO; the shop pastes it into its mail client. */
export function poEmailText(po: typeof purchaseOrders.$inferSelect, vendor: typeof vendors.$inferSelect, lines: { lineNo: number; description: string; vendorPartNo: string | null; qty: number; uom?: string | null; unitCost: number; expectedDate: string | null }[], orgName: string) {
  const fmt = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
  const body = [
    `Hello ${vendor.name},`,
    "",
    `Please find our purchase order ${po.number}${po.revision > 1 ? ` rev ${po.revision}` : ""} below.`,
    "",
    ...lines.map((l) => `${l.lineNo}. ${l.description}${l.vendorPartNo ? ` (your p/n ${l.vendorPartNo})` : ""}: ${l.uom ? qtyWords(l.qty, l.uom) : l.qty} @ ${fmt(l.unitCost)}${l.expectedDate ? `, need by ${l.expectedDate}` : ""}`),
    "",
    `Subtotal ${fmt(Number(po.subtotal))}${Number(po.freight) ? `, freight ${fmt(Number(po.freight))}` : ""}${Number(po.tax) ? `, tax ${fmt(Number(po.tax))}` : ""}. Terms net ${po.termsDays ?? vendor.termsDays}.${po.shipVia ? ` Ship via ${po.shipVia}.` : ""}`,
    po.notes ? `\n${po.notes}` : "",
    "",
    "Please confirm receipt and the delivery date.",
    "",
    orgName,
  ];
  return { subject: `Purchase order ${po.number} from ${orgName}`, body: body.join("\n") };
}

export type Shortage = {
  itemId: string;
  sku: string;
  name: string;
  type: string;
  /** The unit the part is stocked in. Stock, demand, on order and the suggestion are in it. */
  uom: string;
  onHand: number;
  demand: number;
  onOrder: number;
  reorderPoint: number;
  reorderQty: number;
  safetyStock: number;
  suggestedQty: number;
  /** What a PO line would say: whole purchase units that cover the suggestion, the unit, and the stock units in one. */
  buyQty: number;
  buyUom: string;
  buyFactor: number;
  preferredVendorId: string | null;
  /** For one purchase unit. */
  lastCost: number;
  leadTimeDays: number;
};

/**
 * What to buy: demand from open work orders and confirmed orders for buy
 * items, minus stock, minus open POs, topped up to the reorder quantity.
 * Safety stock raises the floor; the vendor price list supplies the cost.
 */
export async function shortageReport(db: DbOrTx, orgId: string): Promise<Shortage[]> {
  const onHandRows = await db
    .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
    .from(inventoryTransactions)
    .where(eq(inventoryTransactions.orgId, orgId))
    .groupBy(inventoryTransactions.itemId);
  const woDemand = await db
    .select({
      itemId: workOrderMaterials.itemId,
      qty: sql<number>`coalesce(sum(${workOrderMaterials.qtyRequired} - ${workOrderMaterials.qtyIssued}), 0)`.mapWith(Number),
    })
    .from(workOrderMaterials)
    .innerJoin(workOrders, eq(workOrders.id, workOrderMaterials.workOrderId))
    .where(and(eq(workOrderMaterials.orgId, orgId), inArray(workOrders.status, ["planned", "released", "in_progress"])))
    .groupBy(workOrderMaterials.itemId);
  const soDemand = await db
    .select({
      itemId: salesOrderLines.itemId,
      qty: sql<number>`coalesce(sum(${salesOrderLines.qty} - ${salesOrderLines.qtyShipped} - ${salesOrderLines.qtyCancelled}), 0)`.mapWith(Number),
    })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(and(eq(salesOrderLines.orgId, orgId), inArray(salesOrders.status, ["confirmed", "in_production", "partially_shipped"]), eq(items.type, "buy")))
    .groupBy(salesOrderLines.itemId);
  const onOrder = await db
    .select({
      itemId: purchaseOrderLines.itemId,
      // A line is in the unit bought; what it brings to the shelf is in the unit stocked.
      qty: sql<number>`coalesce(sum((${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived} - ${purchaseOrderLines.qtyCancelled}) * ${purchaseOrderLines.stockFactor}), 0)`.mapWith(Number),
    })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .where(and(eq(purchaseOrderLines.orgId, orgId), inArray(purchaseOrders.status, [...PO_OPEN_STATUSES]), ne(purchaseOrders.status, "cancelled"), eq(purchaseOrderLines.lineType, "item")))
    .groupBy(purchaseOrderLines.itemId);
  const preferred = await db.select().from(vendorItems).where(and(eq(vendorItems.orgId, orgId), eq(vendorItems.preferred, true)));
  const vendorLead = new Map((await db.select({ id: vendors.id, lead: vendors.leadTimeDays }).from(vendors).where(eq(vendors.orgId, orgId))).map((v) => [v.id, v.lead]));
  const all = await db.select().from(items).where(and(eq(items.orgId, orgId), eq(items.status, "active")));
  const out: Shortage[] = [];
  for (const it of all) {
    if (it.type === "make" || it.type === "phantom" || it.type === "service") continue;
    // What a customer supplies is chased, not bought: see waitingOnCustomers.
    if (it.ownerCustomerId) continue;
    const onHand = onHandRows.find((r) => r.itemId === it.id)?.qty ?? 0;
    const demand = (woDemand.find((r) => r.itemId === it.id)?.qty ?? 0) + (soDemand.find((r) => r.itemId === it.id)?.qty ?? 0);
    const ordered = onOrder.find((r) => r.itemId === it.id)?.qty ?? 0;
    const available = onHand + ordered - demand;
    const floor = Math.max(Number(it.reorderPoint), Number(it.safetyStock));
    if (available < floor || available < 0) {
      const need = Math.max(floor - available, -available, 0);
      const suggested = round4(Math.max(need, Number(it.reorderQty), Number(it.minOrderQty)));
      const vp = preferred.find((p) => p.itemId === it.id);
      const vendorId = vp?.vendorId ?? it.preferredVendorId;
      const bought = buyUnit(it);
      out.push({
        itemId: it.id,
        sku: it.sku,
        name: it.name,
        type: it.type,
        uom: it.uom,
        buyQty: toBuy(suggested, bought.factor, bought.uom),
        buyUom: bought.uom,
        buyFactor: bought.factor,
        onHand: round4(onHand),
        demand: round4(demand),
        onOrder: round4(ordered),
        reorderPoint: Number(it.reorderPoint),
        reorderQty: Number(it.reorderQty),
        safetyStock: Number(it.safetyStock),
        suggestedQty: suggested,
        preferredVendorId: vendorId,
        lastCost: Number(vp?.lastCost) || costPerBuy(Number(it.lastCost) || Number(it.standardCost), bought.factor),
        // The vendor's price list first, then the item's own lead time, then the vendor's usual one (what its POs use).
        leadTimeDays: vp?.leadTimeDays ?? (it.leadTimeDays || (vendorId ? (vendorLead.get(vendorId) ?? 0) : 0)),
      });
    }
  }
  return out.sort((a, b) => a.onHand - a.demand - (b.onHand - b.demand));
}

/** Open PO lines that are late against their expected date. */
export async function latePoLines(db: DbOrTx, orgId: string, asOf: string) {
  return db
    .select({ po: purchaseOrders, line: purchaseOrderLines, vendorName: vendors.name, sku: items.sku })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .leftJoin(items, eq(items.id, purchaseOrderLines.itemId))
    .where(
      and(
        eq(purchaseOrders.orgId, orgId),
        inArray(purchaseOrders.status, [...PO_OPEN_STATUSES]),
        eq(purchaseOrderLines.lineType, "item"),
        sql`${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived} - ${purchaseOrderLines.qtyCancelled} > 0`,
        or(isNull(purchaseOrderLines.expectedDate), sql`${purchaseOrderLines.expectedDate} < ${asOf}`)!,
      ),
    )
    .orderBy(asc(purchaseOrderLines.expectedDate));
}
