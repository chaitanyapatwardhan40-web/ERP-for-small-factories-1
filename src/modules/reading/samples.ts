import { and, desc, eq, gt, inArray, notInArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, items, orgs, purchaseOrderLines, purchaseOrders, salesOrderLines, salesOrders, vendorItems, vendors, type Address } from "@/lib/db/schema";
import { addDays, fmtDate, round4, today } from "@/lib/money";
import { resolveSalesPrice } from "@/modules/sales/service";
import { renderDocPdf, type PdfLine, type PdfParty } from "./render";

/**
 * Documents to try the reader with, made from the company's own records: a
 * vendor's bill for goods received and not yet billed (one price a little
 * above the PO), and a customer's purchase order for things they buy (one
 * line with no item code, one at a lower price than ours).
 */
export type SampleDoc = { filename: string; data: Uint8Array };

const addressLines = (a: Address | null | undefined) =>
  a ? [a.line1, a.line2, [a.city, [a.state, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter((x): x is string => !!x && x.trim() !== "") : [];
const initials = (name: string) =>
  name
    .replace(/[^A-Za-z ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(inc|llc|ltd|co|the|and)$/i.test(w))
    .map((w) => w[0].toUpperCase())
    .join("")
    .slice(0, 3) || "INV";
/** A number that looks like the sender's own, the same each time for the same document. */
const serial = (seed: string, digits: number) => {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return String(h % 10 ** digits).padStart(digits, "0");
};

async function us(db: DbOrTx, orgId: string): Promise<PdfParty> {
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const c = org?.settings.company;
  return { name: c?.legalName || org?.name || "Our company", lines: addressLines(c?.address as Address | undefined) };
}

export async function sampleBill(db: DbOrTx, orgId: string): Promise<SampleDoc | null> {
  const open = await db
    .select({ po: purchaseOrders, l: purchaseOrderLines })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .where(and(eq(purchaseOrderLines.orgId, orgId), eq(purchaseOrderLines.lineType, "item"), gt(purchaseOrderLines.qtyReceived, purchaseOrderLines.qtyBilled), notInArray(purchaseOrders.status, ["draft", "cancelled"])))
    .orderBy(desc(purchaseOrders.orderDate), purchaseOrderLines.lineNo);
  if (!open.length) return null;
  const po = open[0].po;
  const lines = open.filter((r) => r.po.id === po.id).map((r) => r.l);
  const [vendor] = await db.select().from(vendors).where(eq(vendors.id, po.vendorId));
  const parts = await db
    .select({ itemId: vendorItems.itemId, part: vendorItems.vendorPartNo, sku: items.sku })
    .from(items)
    .leftJoin(vendorItems, and(eq(vendorItems.itemId, items.id), eq(vendorItems.vendorId, po.vendorId)))
    .where(inArray(items.id, lines.map((l) => l.itemId).filter((x): x is string => !!x)));
  const date = today();
  const number = `${initials(vendor.name)}-${serial(po.id, 5)}`;
  const pdfLines: PdfLine[] = lines.map((l, k) => {
    const p = parts.find((x) => x.itemId === l.itemId);
    const cost = Number(l.unitCost);
    // The first line comes in a little above the PO price: the reader should point it out.
    const unitPrice = k === 0 ? round4(Math.max(cost + 0.01, Math.round(cost * 1.04 * 100) / 100)) : cost;
    return { partNo: l.vendorPartNo || p?.part || p?.sku || null, description: l.description, qty: round4(Number(l.qtyReceived) - Number(l.qtyBilled)), unitPrice };
  });
  const goods = pdfLines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
  const data = await renderDocPdf({
    title: "INVOICE",
    from: { name: vendor.name, lines: addressLines(vendor.address), email: vendor.email },
    to: await us(db, orgId),
    toLabel: "Bill to",
    meta: [
      ["Invoice No", number],
      ["Invoice date", fmtDate(date)],
      ["Due date", fmtDate(addDays(date, po.termsDays ?? vendor.termsDays ?? 30))],
      ["Your PO", po.number],
      ["Terms", `Net ${po.termsDays ?? vendor.termsDays ?? 30}`],
    ],
    lines: pdfLines,
    freight: goods > 150 ? 18.5 : 0,
    notes: "Thank you for your business.",
  });
  return { filename: `${vendor.name} invoice ${number}.pdf`.replace(/[^\w .-]+/g, ""), data };
}

export async function sampleCustomerPo(db: DbOrTx, orgId: string): Promise<SampleDoc | null> {
  // The customer with the most orders, and the products they order most.
  const [top] = await db
    .select({ customerId: salesOrders.customerId, n: sql<number>`count(*)`.mapWith(Number) })
    .from(salesOrders)
    .where(and(eq(salesOrders.orgId, orgId), notInArray(salesOrders.status, ["cancelled"])))
    .groupBy(salesOrders.customerId)
    .orderBy(desc(sql`count(*)`))
    .limit(1);
  if (!top) return null;
  const [customer] = await db.select().from(customers).where(eq(customers.id, top.customerId));
  const often = await db
    .select({ itemId: salesOrderLines.itemId, n: sql<number>`count(*)`.mapWith(Number), qty: sql<number>`percentile_cont(0.5) within group (order by ${salesOrderLines.qty})`.mapWith(Number) })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.customerId, customer.id), eq(items.status, "active"), gt(items.salesPrice, 0)))
    .groupBy(salesOrderLines.itemId)
    .orderBy(desc(sql`count(*)`))
    .limit(3);
  if (!often.length) return null;
  const date = today();
  const need = addDays(date, 10);
  const rows = await db.select().from(items).where(inArray(items.id, often.map((o) => o.itemId)));
  const pdfLines: PdfLine[] = [];
  for (const [k, o] of often.entries()) {
    const it = rows.find((r) => r.id === o.itemId)!;
    const qty = Math.max(1, Math.round(o.qty || 4));
    const ours = (await resolveSalesPrice(db, orgId, customer.id, it.id, qty, date)) ?? Number(it.salesPrice);
    // One line with only the words, one at the price they last agreed, a little under ours.
    pdfLines.push({ partNo: k === 1 ? null : it.sku, description: it.name, qty, unitPrice: k === 2 ? Math.round(ours * 0.96 * 100) / 100 : ours, neededBy: fmtDate(need) });
  }
  const number = `${initials(customer.name)}-${serial(`${customer.id}${date}`, 4)}`;
  const data = await renderDocPdf({
    title: "PURCHASE ORDER",
    from: { name: customer.name, lines: addressLines(customer.billingAddress), email: customer.email },
    to: await us(db, orgId),
    toLabel: "Vendor",
    shipTo: customer.shippingAddress ? { name: customer.name, lines: addressLines(customer.shippingAddress) } : null,
    meta: [
      ["PO Number", number],
      ["Order date", fmtDate(date)],
      ["Required by", fmtDate(need)],
      ["Terms", `Net ${customer.termsDays}`],
    ],
    lines: pdfLines,
    lineDates: true,
    notes: "Please confirm the delivery date.",
  });
  return { filename: `${customer.name} PO ${number}.pdf`.replace(/[^\w .-]+/g, ""), data };
}
