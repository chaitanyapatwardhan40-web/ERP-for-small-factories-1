import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  customerPaymentApplications,
  customerPayments,
  customers,
  inventoryTransactions,
  invoiceLines,
  invoices,
  items,
  locations,
  purchaseOrderLines,
  purchaseOrders,
  receiptLines,
  receipts,
  salesOrderLines,
  salesOrders,
  shipmentLabels,
  shipmentLines,
  shipments,
  vendors,
} from "@/lib/db/schema";
import { availableToSell } from "@/modules/webshop/service";

/**
 * What the API and the webhooks say about a record: snake_case, amounts as
 * numbers, dates as YYYY-MM-DD, times as ISO 8601. The same shape in both, so
 * a webhook's data can be stored as if it came from a GET.
 */
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function customerOut(c: typeof customers.$inferSelect) {
  return {
    object: "customer",
    id: c.id,
    code: c.code,
    name: c.name,
    email: c.email,
    phone: c.phone,
    terms_days: c.termsDays,
    credit_limit: n(c.creditLimit),
    credit_hold: c.creditHold,
    tax_exempt: c.taxExempt,
    billing_address: c.billingAddress ?? null,
    shipping_address: c.shippingAddress ?? null,
    active: c.active,
    created_at: iso(c.createdAt),
    updated_at: iso(c.updatedAt),
  };
}

export function itemOut(i: typeof items.$inferSelect, stock?: { on_hand: number; available: number }) {
  return {
    object: "item",
    id: i.id,
    sku: i.sku,
    name: i.name,
    description: i.description,
    type: i.type,
    uom: i.uom,
    // How it is bought when that is another unit: a bar holding 144 of the stock unit.
    purchase_uom: i.purchaseUom,
    purchase_factor: n(i.purchaseFactor),
    // A part a customer supplies for their own builds: counted here, never bought or valued.
    supplied_by_customer_id: i.ownerCustomerId,
    serial_numbers: i.trackSerials,
    status: i.status,
    price: n(i.salesPrice),
    barcode: i.barcode,
    category: i.category,
    weight_lb: n(i.weight),
    sold_online: i.soldOnline,
    ...(stock ?? {}),
    created_at: iso(i.createdAt),
    updated_at: iso(i.updatedAt),
  };
}

export async function itemsWithStock(db: DbOrTx, orgId: string, rows: (typeof items.$inferSelect)[]) {
  const ids = rows.map((r) => r.id);
  const available = await availableToSell(db, orgId, ids);
  const shelf = ids.length
    ? await db
        .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
        .from(inventoryTransactions)
        .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
        .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.itemId, ids), inArray(locations.type, ["stock", "customer"])))
        .groupBy(inventoryTransactions.itemId)
    : [];
  const onHand = new Map(shelf.map((s) => [s.itemId, s.qty]));
  return rows.map((r) => itemOut(r, { on_hand: Math.round((onHand.get(r.id) ?? 0) * 10_000) / 10_000, available: available.get(r.id) ?? 0 }));
}

export async function orderOut(db: DbOrTx, orgId: string, id: string) {
  const [row] = await db
    .select({ o: salesOrders, customer: customers.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.id, id), eq(salesOrders.orgId, orgId)));
  if (!row) return null;
  const lines = await db
    .select({ l: salesOrderLines, sku: items.sku })
    .from(salesOrderLines)
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(eq(salesOrderLines.orderId, id))
    .orderBy(asc(salesOrderLines.lineNo));
  const o = row.o;
  return {
    object: "order",
    id: o.id,
    number: o.number,
    status: o.status,
    source: o.source,
    external_ref: o.externalRef,
    customer_id: o.customerId,
    customer_name: row.customer,
    customer_po: o.customerPo,
    order_date: o.orderDate,
    requested_date: o.requestedDate,
    promised_date: o.promisedDate,
    ship_to: o.shipTo ?? null,
    freight: n(o.freight),
    discount_pct: n(o.discountPct),
    subtotal: n(o.subtotal),
    notes: o.notes,
    lines: lines.map(({ l, sku }) => ({
      id: l.id,
      line_no: l.lineNo,
      item_id: l.itemId,
      sku,
      description: l.description,
      qty: n(l.qty),
      unit_price: n(l.unitPrice),
      discount_pct: n(l.discountPct),
      qty_shipped: n(l.qtyShipped),
      qty_invoiced: n(l.qtyInvoiced),
      qty_cancelled: n(l.qtyCancelled),
      promised_date: l.promisedDate,
    })),
    created_at: iso(o.createdAt),
    updated_at: iso(o.updatedAt),
  };
}

export async function shipmentOut(db: DbOrTx, orgId: string, id: string) {
  const [row] = await db
    .select({ s: shipments, order: salesOrders.number })
    .from(shipments)
    .innerJoin(salesOrders, eq(salesOrders.id, shipments.orderId))
    .where(and(eq(shipments.id, id), eq(shipments.orgId, orgId)));
  if (!row) return null;
  const lines = await db
    .select({ l: shipmentLines, sku: items.sku })
    .from(shipmentLines)
    .innerJoin(items, eq(items.id, shipmentLines.itemId))
    .where(eq(shipmentLines.shipmentId, id));
  const [label] = await db
    .select()
    .from(shipmentLabels)
    .where(and(eq(shipmentLabels.shipmentId, id), notInArray(shipmentLabels.status, ["voided"])));
  const s = row.s;
  return {
    object: "shipment",
    id: s.id,
    number: s.number,
    status: s.status,
    order_id: s.orderId,
    order_number: row.order,
    customer_id: s.customerId,
    shipped_at: iso(s.shippedAt),
    carrier: s.carrier,
    tracking: s.tracking,
    tracking_url: label?.trackingUrl ?? null,
    tracking_status: label?.trackingStatus ?? null,
    packages: s.packages,
    weight_lb: n(s.weight),
    freight_charge: n(s.freightCharge),
    ship_to: s.shipTo ?? null,
    invoice_id: s.invoiceId,
    lines: lines.map(({ l, sku }) => ({ order_line_id: l.orderLineId, item_id: l.itemId, sku, qty: n(l.qty), lot: l.lotNumber })),
    created_at: iso(s.createdAt),
    updated_at: iso(s.updatedAt),
  };
}

export async function invoiceOut(db: DbOrTx, orgId: string, id: string) {
  const [row] = await db
    .select({ i: invoices, customer: customers.name })
    .from(invoices)
    .innerJoin(customers, eq(customers.id, invoices.customerId))
    .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)));
  if (!row) return null;
  const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id));
  const i = row.i;
  return {
    object: "invoice",
    id: i.id,
    number: i.number,
    kind: i.kind,
    status: i.status,
    customer_id: i.customerId,
    customer_name: row.customer,
    shipment_id: i.shipmentId,
    issue_date: i.issueDate,
    due_date: i.dueDate,
    subtotal: n(i.subtotal),
    tax: n(i.tax),
    total: n(i.total),
    amount_paid: n(i.amountPaid),
    amount_open: Math.round((Number(i.total) - Number(i.amountPaid)) * 100) / 100,
    pay_link_url: i.payLinkUrl,
    lines: lines.map((l) => ({ description: l.description, qty: n(l.qty), unit_price: n(l.unitPrice), amount: n(l.amount) })),
    created_at: iso(i.createdAt),
    updated_at: iso(i.updatedAt),
  };
}

export async function purchaseOrderOut(db: DbOrTx, orgId: string, id: string) {
  const [row] = await db
    .select({ p: purchaseOrders, vendor: vendors.name })
    .from(purchaseOrders)
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.orgId, orgId)));
  if (!row) return null;
  const lines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, id)).orderBy(asc(purchaseOrderLines.lineNo));
  const p = row.p;
  return {
    object: "purchase_order",
    id: p.id,
    number: p.number,
    status: p.status,
    vendor_id: p.vendorId,
    vendor_name: row.vendor,
    order_date: p.orderDate,
    expected_date: p.expectedDate,
    confirmed_date: p.confirmedDate,
    // Quantities and the cost are in the line's own unit; stock_factor is how many stock units one of them holds.
    lines: lines.map((l) => ({ id: l.id, item_id: l.itemId, type: l.lineType, description: l.description, qty: n(l.qty), uom: l.uom, stock_factor: n(l.stockFactor), unit_cost: n(l.unitCost), qty_received: n(l.qtyReceived), qty_cancelled: n(l.qtyCancelled) })),
    created_at: iso(p.createdAt),
    updated_at: iso(p.updatedAt),
  };
}

export async function receiptOut(db: DbOrTx, orgId: string, id: string) {
  const [row] = await db
    .select({ r: receipts, po: purchaseOrders.number })
    .from(receipts)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, receipts.poId))
    .where(and(eq(receipts.id, id), eq(receipts.orgId, orgId)));
  if (!row) return null;
  const lines = await db
    .select({ l: receiptLines, sku: items.sku, uom: purchaseOrderLines.uom, factor: purchaseOrderLines.stockFactor })
    .from(receiptLines)
    .innerJoin(items, eq(items.id, receiptLines.itemId))
    .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, receiptLines.poLineId))
    .where(eq(receiptLines.receiptId, id));
  return {
    object: "receipt",
    id: row.r.id,
    number: row.r.number,
    purchase_order_id: row.r.poId,
    purchase_order_number: row.po,
    received_at: iso(row.r.receivedAt),
    packing_slip: row.r.packingSlip,
    lines: lines.map(({ l, sku, uom, factor }) => ({ item_id: l.itemId, sku, qty: n(l.qty), uom, stock_qty: n(Number(l.qty) * (Number(factor) || 1)), unit_cost: n(l.unitCost), lot: l.lotNumber })),
  };
}

export async function paymentOut(db: DbOrTx, orgId: string, id: string) {
  const [row] = await db
    .select({ p: customerPayments, customer: customers.name })
    .from(customerPayments)
    .innerJoin(customers, eq(customers.id, customerPayments.customerId))
    .where(and(eq(customerPayments.id, id), eq(customerPayments.orgId, orgId)));
  if (!row) return null;
  const applied = await db
    .select({ invoiceId: customerPaymentApplications.invoiceId, amount: customerPaymentApplications.amount, number: invoices.number })
    .from(customerPaymentApplications)
    .innerJoin(invoices, eq(invoices.id, customerPaymentApplications.invoiceId))
    .where(eq(customerPaymentApplications.paymentId, id));
  const p = row.p;
  return {
    object: "payment",
    id: p.id,
    number: p.number,
    customer_id: p.customerId,
    customer_name: row.customer,
    amount: n(p.amount),
    paid_at: p.paidAt,
    method: p.method,
    reference: p.reference,
    unapplied: n(p.unapplied),
    applied_to: applied.map((a) => ({ invoice_id: a.invoiceId, invoice_number: a.number, amount: n(a.amount) })),
    created_at: iso(p.createdAt),
  };
}
