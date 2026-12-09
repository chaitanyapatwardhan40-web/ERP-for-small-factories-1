import { and, desc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { contacts, customers, items, purchaseOrderLines, purchaseOrders, salesOrderLines, salesOrders, vendorBills, vendorItems, vendors } from "@/lib/db/schema";
import { normalizeCode, normalizeEmail, normalizeName, similarity } from "@/lib/similar";
import { round4, today } from "@/lib/money";
import { resolveSalesPrice } from "@/modules/sales/service";
import type { ReadDoc } from "./types";

/**
 * What a read document matches in our records, and where it differs. The
 * proposal is advice for the person confirming: every match can be changed
 * on the page, and nothing here writes.
 */

export type BillLineProposal = {
  i: number;
  poLineId: string | null;
  itemId: string | null;
  how: "part" | "sku" | "name" | null;
  /** On the PO line: received and not billed yet (service lines: ordered and not billed). */
  open: number | null;
  poPrice: number | null;
  qty: number;
  unitCost: number;
  notes: string[];
};

export type BillProposal = {
  vendorId: string | null;
  vendorSure: boolean;
  poId: string | null;
  poNumber: string | null;
  poSure: boolean;
  lines: BillLineProposal[];
  /** Received on the PO and not on this bill: they stay open for a later bill. */
  missing: { poLineId: string; description: string; open: number }[];
  duplicate: { id: string; number: string } | null;
  sums: { lines: number; tax: number; freight: number; total: number; docTotal: number | null };
  notes: string[];
};

export type OrderLineProposal = {
  i: number;
  itemId: string | null;
  how: "sku" | "barcode" | "history" | "name" | null;
  qty: number;
  price: number | null;
  ourPrice: number | null;
  neededBy: string | null;
  notes: string[];
};

export type OrderProposal = {
  customerId: string | null;
  customerSure: boolean;
  duplicate: { id: string; number: string } | null;
  lines: OrderLineProposal[];
  notes: string[];
};

const fmt = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
const qtyWord = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
const digits = (s: string | null | undefined) => (s ?? "").replace(/\D+/g, "").replace(/^0+/, "");

/** Who sent it: an email on file first, then the name, closest first. */
async function partyMatch(db: DbOrTx, orgId: string, type: "vendor" | "customer", name: string | null, email: string | null): Promise<{ id: string | null; sure: boolean }> {
  const table = type === "vendor" ? vendors : customers;
  const rows = await db.select({ id: table.id, name: table.name, email: table.email }).from(table).where(eq(table.orgId, orgId));
  const e = normalizeEmail(email);
  if (e) {
    const own = rows.find((r) => normalizeEmail(r.email) === e);
    if (own) return { id: own.id, sure: true };
    const [c] = await db
      .select({ partyId: contacts.partyId })
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId), eq(contacts.partyType, type), sql`lower(${contacts.email}) = ${e}`))
      .limit(1);
    if (c) return { id: c.partyId, sure: true };
  }
  if (!name) return { id: null, sure: false };
  let best: { id: string; score: number } | null = null;
  for (const r of rows) {
    const score = normalizeName(r.name) === normalizeName(name) ? 1 : similarity(r.name, name);
    if (!best || score > best.score) best = { id: r.id, score };
  }
  if (!best || best.score < 0.8) return { id: null, sure: false };
  return { id: best.id, sure: best.score >= 0.92 };
}

// --- A vendor's bill ----------------------------------------------------------------------------

type PoLine = typeof purchaseOrderLines.$inferSelect & { sku: string | null; barcode: string | null; itemName: string | null; vendorPart: string | null };

async function billablePoLines(db: DbOrTx, orgId: string, poIds: string[], vendorId: string | null): Promise<PoLine[]> {
  if (!poIds.length) return [];
  const rows = await db
    .select({ l: purchaseOrderLines, sku: items.sku, barcode: items.barcode, itemName: items.name, vendorPart: vendorItems.vendorPartNo })
    .from(purchaseOrderLines)
    .leftJoin(items, eq(items.id, purchaseOrderLines.itemId))
    .leftJoin(vendorItems, and(eq(vendorItems.itemId, purchaseOrderLines.itemId), vendorId ? eq(vendorItems.vendorId, vendorId) : sql`false`))
    .where(and(eq(purchaseOrderLines.orgId, orgId), inArray(purchaseOrderLines.poId, poIds)))
    .orderBy(purchaseOrderLines.lineNo);
  return rows.map((r) => ({ ...r.l, sku: r.sku, barcode: r.barcode, itemName: r.itemName, vendorPart: r.vendorPart }));
}

const openOn = (l: PoLine) => round4(l.lineType === "item" ? Number(l.qtyReceived) - Number(l.qtyBilled) : Number(l.qty) - Number(l.qtyBilled));

/** How well a line on the bill fits a line on the PO: the vendor's part number, our SKU, then the words. */
function fitBillLine(doc: ReadDoc["lines"][number], l: PoLine): { score: number; how: BillLineProposal["how"] } {
  const part = normalizeCode(doc.partNo);
  if (part && (part === normalizeCode(l.vendorPartNo) || part === normalizeCode(l.vendorPart))) return { score: 100, how: "part" };
  if (part && (part === normalizeCode(l.sku) || part === normalizeCode(l.barcode))) return { score: 90, how: "sku" };
  const words = Math.max(similarity(doc.description, l.description), l.itemName ? similarity(doc.description, l.itemName) : 0);
  if (words >= 0.55) return { score: 40 + words * 40 + (doc.qty !== null && Math.abs(doc.qty - openOn(l)) < 1e-6 ? 10 : 0), how: "name" };
  return { score: 0, how: null };
}

export async function matchBill(db: DbOrTx, orgId: string, doc: ReadDoc): Promise<BillProposal> {
  const notes: string[] = [];
  let vendor = await partyMatch(db, orgId, "vendor", doc.partyName, doc.partyEmail);
  // The PO the bill quotes: by its number, ours or with the zeros left off.
  const candidates = await db
    .select({ id: purchaseOrders.id, number: purchaseOrders.number, vendorId: purchaseOrders.vendorId, status: purchaseOrders.status })
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.orgId, orgId), notInArray(purchaseOrders.status, ["draft", "cancelled"])))
    .orderBy(desc(purchaseOrders.orderDate));
  let po = doc.poNumber ? (candidates.find((p) => normalizeCode(p.number) === normalizeCode(doc.poNumber)) ?? candidates.find((p) => digits(p.number) && digits(p.number) === digits(doc.poNumber))) : undefined;
  let poSure = !!po;
  if (po && !vendor.id) vendor = { id: po.vendorId, sure: true };
  if (po && vendor.id && po.vendorId !== vendor.id) {
    notes.push(`${po.number} is with another vendor; check which PO this bill is for.`);
    poSure = false;
  }
  if (doc.poNumber && !po) notes.push(`The bill quotes PO ${doc.poNumber}, which is not on file.`);
  // No PO quoted: the vendor's PO with the most of these lines received and not billed.
  if (!po && vendor.id) {
    const mine = candidates.filter((p) => p.vendorId === vendor.id);
    const lines = await billablePoLines(db, orgId, mine.map((p) => p.id), vendor.id);
    let best: { id: string; score: number } | null = null;
    for (const p of mine) {
      const open = lines.filter((l) => l.poId === p.id && openOn(l) > 1e-9);
      if (!open.length) continue;
      const score = doc.lines.reduce((s, dl) => s + Math.max(0, ...open.map((l) => fitBillLine(dl, l).score)), 0);
      if (score > 0 && (!best || score > best.score)) best = { id: p.id, score };
    }
    if (best) po = mine.find((p) => p.id === best!.id);
  }
  const poLines = po ? (await billablePoLines(db, orgId, [po.id], vendor.id)).filter((l) => openOn(l) > 1e-9) : [];
  // Pair each line on the bill with a PO line, best fits first.
  const pairs: { i: number; l: PoLine; score: number; how: BillLineProposal["how"] }[] = [];
  doc.lines.forEach((dl, i) => {
    for (const l of poLines) {
      const f = fitBillLine(dl, l);
      if (f.score >= 50) pairs.push({ i, l, ...f });
    }
  });
  pairs.sort((a, b) => b.score - a.score);
  const taken = new Map<number, (typeof pairs)[number]>();
  const used = new Set<string>();
  for (const p of pairs) {
    if (taken.has(p.i) || used.has(p.l.id)) continue;
    taken.set(p.i, p);
    used.add(p.l.id);
  }
  const lines: BillLineProposal[] = doc.lines.map((dl, i) => {
    const p = taken.get(i);
    const qty = dl.qty ?? (p ? openOn(p.l) : 1);
    const unitCost = dl.unitPrice ?? (dl.amount !== null && qty ? round4(dl.amount / qty) : p ? Number(p.l.unitCost) : 0);
    const out: BillLineProposal = { i, poLineId: p?.l.id ?? null, itemId: p?.l.itemId ?? null, how: p?.how ?? null, open: p ? openOn(p.l) : null, poPrice: p ? Number(p.l.unitCost) : null, qty, unitCost, notes: [] };
    if (!p) out.notes.push(po ? `Not on ${po.number}: billed as an expense unless you pick its line.` : "No PO line: billed as an expense.");
    else {
      const open = openOn(p.l);
      if (qty > open + 1e-6) out.notes.push(`Billed for ${qtyWord(qty)}; ${qtyWord(open)} ${p.l.lineType === "item" ? "received and not billed yet" : "ordered and not billed yet"}.`);
      else if (qty < open - 1e-6) out.notes.push(`${qtyWord(qty)} of the ${qtyWord(open)} received; the rest stays open for a later bill.`);
      const diff = round4(unitCost - Number(p.l.unitCost));
      if (Math.abs(diff) > 0.00005) out.notes.push(`${fmt(unitCost)} each against ${fmt(Number(p.l.unitCost))} on the PO: ${diff > 0 ? "+" : "-"}${fmt(Math.abs(round4(diff * qty)))} in all.`);
    }
    return out;
  });
  const missing = poLines.filter((l) => !used.has(l.id)).map((l) => ({ poLineId: l.id, description: l.description, open: openOn(l) }));
  const lineSum = round4(lines.reduce((s, l) => s + l.qty * l.unitCost, 0));
  const tax = doc.tax ?? 0;
  const freight = doc.freight ?? 0;
  const total = round4(lineSum + tax + freight);
  if (doc.subtotal !== null && Math.abs(doc.subtotal - lineSum) > 0.02) notes.push(`The lines add up to ${fmt(lineSum)}; the bill's subtotal says ${fmt(doc.subtotal)}.`);
  if (doc.total !== null && Math.abs(doc.total - total) > 0.02) notes.push(`Lines, freight and tax come to ${fmt(total)}; the bill's total says ${fmt(doc.total)}.`);
  let duplicate: BillProposal["duplicate"] = null;
  if (vendor.id && doc.number) {
    const [d] = await db
      .select({ id: vendorBills.id, number: vendorBills.number })
      .from(vendorBills)
      .where(and(eq(vendorBills.orgId, orgId), eq(vendorBills.vendorId, vendor.id), ne(vendorBills.status, "void"), sql`lower(${vendorBills.vendorRef}) = ${doc.number.toLowerCase()}`))
      .limit(1);
    if (d) {
      duplicate = d;
      notes.push(`${d.number} already records this vendor's invoice ${doc.number}.`);
    }
  }
  if (!vendor.id) notes.push(doc.partyName ? `${doc.partyName} is not a vendor on file: pick one, or add them first.` : "Pick the vendor.");
  return { vendorId: vendor.id, vendorSure: vendor.sure, poId: po?.id ?? null, poNumber: po?.number ?? null, poSure, lines, missing, duplicate, sums: { lines: lineSum, tax, freight, total, docTotal: doc.total }, notes };
}

// --- A customer's purchase order ------------------------------------------------------------------

/** `draftId`: the portal's own draft for this PO, which is not a duplicate of it. */
export async function matchOrder(db: DbOrTx, orgId: string, doc: ReadDoc, knownCustomerId?: string | null, draftId?: string | null): Promise<OrderProposal> {
  const notes: string[] = [];
  const customer = knownCustomerId ? { id: knownCustomerId, sure: true } : await partyMatch(db, orgId, "customer", doc.partyName, doc.partyEmail);
  const catalog = await db
    .select({ id: items.id, sku: items.sku, barcode: items.barcode, name: items.name })
    .from(items)
    .where(and(eq(items.orgId, orgId), eq(items.status, "active")));
  // What this customer has ordered before, by the words on the line.
  const history = customer.id
    ? await db
        .select({ itemId: salesOrderLines.itemId, description: salesOrderLines.description })
        .from(salesOrderLines)
        .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
        .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.customerId, customer.id)))
        .orderBy(desc(salesOrders.orderDate))
        .limit(400)
    : [];
  const date = doc.date ?? today();
  const lines: OrderLineProposal[] = [];
  for (const [i, dl] of doc.lines.entries()) {
    const part = normalizeCode(dl.partNo);
    let item: { id: string } | undefined;
    let how: OrderLineProposal["how"] = null;
    if (part) {
      item = catalog.find((c) => normalizeCode(c.sku) === part);
      if (item) how = "sku";
      else if ((item = catalog.find((c) => c.barcode && normalizeCode(c.barcode) === part))) how = "barcode";
    }
    if (!item && dl.description) {
      const past = history.find((h) => h.itemId && normalizeName(h.description) === normalizeName(dl.description));
      if (past?.itemId) {
        item = { id: past.itemId };
        how = "history";
      }
    }
    let nameScore = 0;
    if (!item && dl.description) {
      for (const c of catalog) {
        const s = Math.max(similarity(dl.description, c.name), part ? similarity(dl.partNo ?? "", c.sku) : 0);
        if (s > nameScore) {
          nameScore = s;
          item = s >= 0.6 ? { id: c.id } : item;
        }
      }
      if (item) how = "name";
    }
    const qty = dl.qty ?? 1;
    const ourPrice = item && customer.id ? await resolveSalesPrice(db, orgId, customer.id, item.id, qty, date) : item ? await resolveSalesPrice(db, orgId, null, item.id, qty, date) : null;
    const out: OrderLineProposal = { i, itemId: item?.id ?? null, how, qty, price: dl.unitPrice, ourPrice, neededBy: dl.neededBy ?? doc.neededBy, notes: [] };
    if (!item) out.notes.push("No product matched: pick one.");
    else if (how === "name" && nameScore < 0.85) out.notes.push("Matched by the words only: check the product.");
    if (dl.qty === null) out.notes.push("No quantity on the PO line.");
    if (out.price !== null && out.ourPrice !== null && Math.abs(out.price - out.ourPrice) > Math.max(0.005, out.ourPrice * 0.005)) out.notes.push(`Their price ${fmt(out.price)}; ours ${fmt(out.ourPrice)}.`);
    lines.push(out);
  }
  let duplicate: OrderProposal["duplicate"] = null;
  if (customer.id && doc.number) {
    const [d] = await db
      .select({ id: salesOrders.id, number: salesOrders.number })
      .from(salesOrders)
      .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.customerId, customer.id), sql`lower(${salesOrders.customerPo}) = ${doc.number.toLowerCase()}`, ne(salesOrders.status, "cancelled"), draftId ? ne(salesOrders.id, draftId) : undefined))
      .limit(1);
    if (d) {
      duplicate = d;
      notes.push(`Their PO ${doc.number} is already order ${d.number}.`);
    }
  }
  if (!customer.id) notes.push(doc.partyName ? `${doc.partyName} is not a customer on file: pick one, or add them first.` : "Pick the customer.");
  return { customerId: customer.id, customerSure: customer.sure, duplicate, lines, notes };
}
