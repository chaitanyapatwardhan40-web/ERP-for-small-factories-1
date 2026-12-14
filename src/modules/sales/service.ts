import { and, asc, desc, eq, ilike, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  attachments,
  customerPrices,
  customers,
  invoices,
  items,
  leads,
  orderChanges,
  orgs,
  quoteLines,
  quotes,
  salesOrderLines,
  salesOrders,
  shipments,
  workOrders,
  type Address,
  type OrderSource,
  type QUOTE_STATUSES,
} from "@/lib/db/schema";
import { nextNumber } from "@/lib/numbering";
import { audit } from "@/lib/audit";
import { round4, roundPrice } from "@/lib/money";
import { costAt, type CostBreakdown, type CostModel } from "@/lib/costing";
import { breakAt, estimateModel, type Estimate, type QuoteBreak } from "@/lib/estimate";
import { rollUpCost } from "@/modules/items/service";
import { usableAddress } from "@/lib/forms";
import { SalesError } from "./errors";
import { settleEstimate, workCenterRates } from "./estimate";
import { chargeItemFor, copyLineDrawings, itemWithSku, makePartFromLine } from "./parts";

export { SalesError };

type Actor = { orgId: string; userId: string };

export type QuoteLineInput = {
  /** The line's id when it was saved before, so the files attached to it stay with it. */
  id?: string | null;
  itemId?: string | null;
  description: string;
  qty: number;
  materialCost?: number;
  laborCost?: number;
  outsideCost?: number;
  overheadCost?: number;
  marginPct?: number;
  unitPrice?: number;
  leadTimeDays?: number;
  discountPct?: number | null;
  notes?: string | null;
  /** A part not in Items yet: the customer's part number and revision, and what it is built from. */
  partNo?: string | null;
  revision?: string | null;
  estimate?: Estimate | null;
  /** The line priced at other quantities: a typed price, or blank for the margin's. */
  breaks?: { qty: number; unitPrice?: number | null }[];
};

/** Price = cost / (1 - margin), to the cent (`roundPrice`). A 30% margin on $70 cost is $100. */
export function priceFromCost(line: QuoteLineInput): number {
  const cost =
    Number(line.materialCost ?? 0) +
    Number(line.laborCost ?? 0) +
    Number(line.outsideCost ?? 0) +
    Number(line.overheadCost ?? 0);
  const margin = Math.min(99, Math.max(0, Number(line.marginPct ?? 0)));
  if (cost === 0) return round4(Number(line.unitPrice ?? 0));
  return roundPrice(cost / (1 - margin / 100));
}

/** Extended amount of a line after its discount. */
export function lineAmount(qty: number, unitPrice: number, discountPct = 0) {
  return round4(Number(qty) * Number(unitPrice) * (1 - Math.min(100, Math.max(0, Number(discountPct))) / 100));
}

/** Cost build-up for an item from its BOM and routing, for a quote line prefill. */
export async function estimateLine(db: DbOrTx, orgId: string, itemId: string, qty: number, overheadPct: number) {
  const cost = await rollUpCost(db, orgId, itemId, { overheadPct }, Math.max(1, qty));
  return {
    materialCost: cost.material,
    laborCost: cost.labor,
    outsideCost: cost.outside,
    overheadCost: cost.overhead,
  };
}

/**
 * The price to charge a customer for an item: their own price list (best
 * quantity break that is valid today), then the general price list, then the
 * item's list price.
 */
export async function resolveSalesPrice(db: DbOrTx, orgId: string, customerId: string | null, itemId: string, qty: number, date: string): Promise<number | null> {
  const rows = await db
    .select()
    .from(customerPrices)
    .where(
      and(
        eq(customerPrices.orgId, orgId),
        eq(customerPrices.itemId, itemId),
        customerId ? or(eq(customerPrices.customerId, customerId), isNull(customerPrices.customerId))! : isNull(customerPrices.customerId),
        lte(customerPrices.minQty, qty),
        or(isNull(customerPrices.validFrom), sql`${customerPrices.validFrom} <= ${date}`)!,
        or(isNull(customerPrices.validTo), sql`${customerPrices.validTo} >= ${date}`)!,
      ),
    );
  const pick = (list: typeof rows) => list.sort((a, b) => Number(b.minQty) - Number(a.minQty))[0];
  const own = customerId ? pick(rows.filter((r) => r.customerId === customerId)) : undefined;
  const general = pick(rows.filter((r) => !r.customerId));
  const hit = own ?? general;
  if (hit) return Number(hit.unitPrice);
  const [it] = await db.select({ salesPrice: items.salesPrice }).from(items).where(eq(items.id, itemId));
  return it ? Number(it.salesPrice) : null;
}

/** Price hints for a line editor: every item that has a price-list entry for this customer. */
export type PriceHint = { price: number; partNo?: string | null; breaks?: { minQty: number; price: number }[] };

/** Prices per item for the line editor: the base price plus quantity breaks, customer-specific over general. */
export async function priceHintsFor(db: DbOrTx, orgId: string, customerId: string | null, date: string): Promise<Record<string, PriceHint>> {
  const rows = await db
    .select()
    .from(customerPrices)
    .where(and(eq(customerPrices.orgId, orgId), customerId ? or(eq(customerPrices.customerId, customerId), isNull(customerPrices.customerId))! : isNull(customerPrices.customerId)));
  return hintsFrom(rows, customerId, date);
}

/**
 * The price hints for every customer at once ("" for a customer with no list of its own),
 * so a form can follow whichever customer is picked without loading again.
 */
export async function priceHintsByCustomer(db: DbOrTx, orgId: string, date: string): Promise<Record<string, Record<string, PriceHint>>> {
  const rows = await db.select().from(customerPrices).where(eq(customerPrices.orgId, orgId));
  const out: Record<string, Record<string, PriceHint>> = { "": hintsFrom(rows, null, date) };
  for (const c of new Set(rows.map((r) => r.customerId).filter((x): x is string => !!x))) out[c] = hintsFrom(rows, c, date);
  return out;
}

function hintsFrom(all: (typeof customerPrices.$inferSelect)[], customerId: string | null, date: string): Record<string, PriceHint> {
  const rows = all.filter((r) => !r.customerId || r.customerId === customerId);
  const byItem: Record<string, { own: Map<number, number>; general: Map<number, number> }> = {};
  for (const r of rows) {
    if (r.validFrom && r.validFrom > date) continue;
    if (r.validTo && r.validTo < date) continue;
    const slot = (byItem[r.itemId] ??= { own: new Map(), general: new Map() });
    (r.customerId ? slot.own : slot.general).set(Number(r.minQty), Number(r.unitPrice));
  }
  const out: Record<string, PriceHint> = {};
  for (const [itemId, slot] of Object.entries(byItem)) {
    // A customer's own list replaces the general one at the same break.
    const merged = new Map<number, number>([...slot.general, ...slot.own]);
    const breaks = [...merged.entries()].map(([minQty, price]) => ({ minQty, price })).sort((a, b) => a.minQty - b.minQty);
    const base = breaks.find((b) => b.minQty <= 1);
    if (!base && !breaks.length) continue;
    out[itemId] = { price: (base ?? breaks[0]).price, breaks };
  }
  return out;
}

/** A quote made from a lead carries the lead with it: quoting, then won or lost. */
async function moveLead(db: DbOrTx, orgId: string, leadId: string, stage: "quoting" | "won" | "lost", customerId?: string | null, lostReason?: string | null) {
  await db
    .update(leads)
    .set({ stage, ...(customerId ? { customerId } : {}), ...(lostReason ? { lostReason } : {}), updatedAt: new Date() })
    .where(and(eq(leads.id, leadId), eq(leads.orgId, orgId)));
}

export async function createQuote(
  db: DbOrTx,
  actor: Actor,
  input: {
    customerId: string;
    quoteDate: string;
    validUntil?: string | null;
    customerRfq?: string | null;
    contactName?: string | null;
    terms?: string | null;
    discountPct?: number | null;
    notes?: string | null;
    leadId?: string | null;
    lines: QuoteLineInput[];
  },
) {
  if (!input.lines.length) throw new SalesError("A quote needs at least one line");
  const number = await nextNumber(db, actor.orgId, "quote");
  const [quote] = await db
    .insert(quotes)
    .values({
      orgId: actor.orgId,
      number,
      customerId: input.customerId,
      leadId: input.leadId ?? null,
      quoteDate: input.quoteDate,
      validUntil: input.validUntil ?? null,
      customerRfq: input.customerRfq ?? null,
      contactName: input.contactName ?? null,
      terms: input.terms ?? null,
      discountPct: Number(input.discountPct ?? 0),
      notes: input.notes ?? null,
    })
    .returning();
  const lines = await replaceQuoteLines(db, actor, quote.id, input.lines);
  await audit(db, { ...actor, action: "quote.create", entityType: "quote", entityId: quote.id });
  if (input.leadId) await moveLead(db, actor.orgId, input.leadId, "quoting", input.customerId);
  return { ...quote, lines };
}

/** Edit a quote; a sent quote becomes the next revision. */
export async function updateQuote(
  db: DbOrTx,
  actor: Actor,
  quoteId: string,
  input: { customerId: string; quoteDate: string; validUntil?: string | null; customerRfq?: string | null; contactName?: string | null; terms?: string | null; discountPct?: number | null; notes?: string | null; lines: QuoteLineInput[] },
) {
  const [q] = await db.select().from(quotes).where(and(eq(quotes.id, quoteId), eq(quotes.orgId, actor.orgId)));
  if (!q) throw new SalesError("Quote not found");
  if (q.status === "accepted") throw new SalesError("An accepted quote cannot be edited; change the sales order");
  if (!input.lines.length) throw new SalesError("A quote needs at least one line");
  const revision = q.status === "draft" ? q.revision : q.revision + 1;
  await db
    .update(quotes)
    .set({
      customerId: input.customerId,
      quoteDate: input.quoteDate,
      validUntil: input.validUntil ?? null,
      customerRfq: input.customerRfq ?? null,
      contactName: input.contactName ?? null,
      terms: input.terms ?? null,
      discountPct: Number(input.discountPct ?? 0),
      notes: input.notes ?? null,
      revision,
      status: q.status === "expired" || q.status === "lost" ? "draft" : q.status,
      updatedAt: new Date(),
    })
    .where(eq(quotes.id, quoteId));
  const lines = await replaceQuoteLines(db, actor, quoteId, input.lines);
  await audit(db, { ...actor, action: "quote.update", entityType: "quote", entityId: quoteId, data: { revision } });
  return lines;
}

/**
 * Save a quote's lines. A line for a part not in Items yet is costed from its
 * estimate here, on the server, the way its routing and BOM will cost it once
 * won; a line naming an item with no cost at all (an import, the assistant,
 * another program) takes the item's own cost build-up, so the margin is never
 * a made-up 100%. Other quantities are priced the same way at their quantity.
 * Lines keep their ids, so drawings attached to them stay; files on lines
 * that were removed go with them. Returns the saved lines in order.
 */
export async function replaceQuoteLines(db: DbOrTx, actor: Actor, quoteId: string, input: QuoteLineInput[]) {
  const before = await db.select({ id: quoteLines.id }).from(quoteLines).where(and(eq(quoteLines.quoteId, quoteId), eq(quoteLines.orgId, actor.orgId)));
  const had = new Set(before.map((r) => r.id));
  await db.delete(quoteLines).where(and(eq(quoteLines.quoteId, quoteId), eq(quoteLines.orgId, actor.orgId)));
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const overheadPct = Number(org?.settings.overheadPct ?? 0);
  const rates = input.some((l) => !l.itemId && l.estimate) ? await workCenterRates(db, actor.orgId) : {};
  const uncosted = (l: QuoteLineInput) => !!l.itemId && l.materialCost == null && l.laborCost == null && l.outsideCost == null && l.overheadCost == null;
  const made = new Set(
    input.some((l) => l.itemId && l.breaks?.length)
      ? (await db.select({ id: items.id }).from(items).where(and(eq(items.orgId, actor.orgId), inArray(items.id, input.map((l) => l.itemId).filter((x): x is string => !!x)), inArray(items.type, ["make", "phantom"])))).map((r) => r.id)
      : [],
  );
  const used = new Set<string>();
  let subtotal = 0;
  const rows = [];
  for (const [i, l] of input.entries()) {
    const qty = Number(l.qty);
    let costs = { materialCost: Number(l.materialCost ?? 0), laborCost: Number(l.laborCost ?? 0), outsideCost: Number(l.outsideCost ?? 0), overheadCost: Number(l.overheadCost ?? 0) };
    let estimate: Estimate | null = null;
    let model: CostModel | null = null;
    const partNo = l.itemId ? null : (l.partNo ?? "").trim() || null;
    if (!l.itemId) {
      estimate = await settleEstimate(db, actor.orgId, l.estimate ?? null, overheadPct);
      if (estimate && !partNo) throw new SalesError(`Line ${i + 1} (${l.description}) has an estimate: give the part its number, which it keeps when the quote is won.`);
      if (partNo) {
        const taken = await itemWithSku(db, actor.orgId, partNo);
        if (taken) throw new SalesError(`${taken.sku} is already in Items (${taken.name}). Pick it on line ${i + 1} instead of typing its number.`);
      }
      if (estimate) {
        model = estimateModel(estimate, rates);
        const c = costAt(model, qty, overheadPct);
        costs = { materialCost: c.material, laborCost: c.labor, outsideCost: c.outside, overheadCost: c.overhead };
      }
    } else if (uncosted(l)) {
      costs = await estimateLine(db, actor.orgId, l.itemId, qty, overheadPct).catch(() => costs);
    }
    const marginPct = Number(l.marginPct ?? 0);
    const unitPrice = l.unitPrice && l.unitPrice > 0 ? round4(l.unitPrice) : priceFromCost({ ...l, ...costs, marginPct });
    const main: CostBreakdown = { material: round4(costs.materialCost), labor: round4(costs.laborCost), outside: round4(costs.outsideCost), overhead: round4(costs.overheadCost), total: round4(costs.materialCost + costs.laborCost + costs.outsideCost + costs.overheadCost) };
    // Other quantities: the setup shared by each run where the line has a cost build-up; else the line's price.
    const wanted = [...new Map((l.breaks ?? []).filter((b) => Number(b.qty) > 0 && Number(b.qty) !== qty).map((b) => [Number(b.qty), b])).values()].sort((a, b) => Number(a.qty) - Number(b.qty)).slice(0, 4);
    const breaks: QuoteBreak[] = [];
    for (const b of wanted) {
      const q = Number(b.qty);
      const typed = Number(b.unitPrice) > 0 ? Number(b.unitPrice) : null;
      if (model) breaks.push(breakAt(costAt(model, q, overheadPct), q, marginPct, typed));
      else if (l.itemId && made.has(l.itemId)) breaks.push(breakAt(await rollUpCost(db, actor.orgId, l.itemId, { overheadPct }, q).catch(() => main), q, marginPct, typed));
      else breaks.push(breakAt(main, q, marginPct, typed ?? unitPrice));
    }
    const discountPct = Number(l.discountPct ?? 0);
    subtotal += lineAmount(qty, unitPrice, discountPct);
    const id = l.id && had.has(l.id) && !used.has(l.id) ? l.id : null;
    if (id) used.add(id);
    rows.push({
      ...(id ? { id } : {}),
      orgId: actor.orgId,
      quoteId,
      lineNo: i + 1,
      itemId: l.itemId ?? null,
      description: l.description,
      qty,
      materialCost: main.material,
      laborCost: main.labor,
      outsideCost: main.outside,
      overheadCost: main.overhead,
      marginPct,
      unitPrice,
      leadTimeDays: Number(l.leadTimeDays ?? 14),
      discountPct,
      notes: l.notes ?? null,
      partNo,
      revision: l.itemId ? null : (l.revision ?? "").trim() || null,
      estimate,
      breaks,
    });
  }
  const saved = rows.length ? await db.insert(quoteLines).values(rows).returning() : [];
  const gone = [...had].filter((id) => !used.has(id));
  if (gone.length) await db.delete(attachments).where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, "quote-line"), inArray(attachments.entityId, gone)));
  await db.update(quotes).set({ subtotal: round4(subtotal), updatedAt: new Date() }).where(eq(quotes.id, quoteId));
  return saved.sort((a, b) => a.lineNo - b.lineNo);
}

export async function setQuoteStatus(
  db: DbOrTx,
  actor: Actor,
  quoteId: string,
  status: (typeof QUOTE_STATUSES)[number],
  lostReason?: string,
) {
  const [q] = await db
    .update(quotes)
    .set({ status, lostReason: lostReason ?? null, updatedAt: new Date() })
    .where(and(eq(quotes.id, quoteId), eq(quotes.orgId, actor.orgId)))
    .returning({ leadId: quotes.leadId });
  if (q?.leadId && status === "lost") await moveLead(db, actor.orgId, q.leadId, "lost", null, lostReason);
  await audit(db, { ...actor, action: `quote.${status}`, entityType: "quote", entityId: quoteId });
}

/** Remove a quote nothing was built on. An accepted quote stays: its order points at it. */
export async function deleteQuote(db: DbOrTx, actor: Actor, quoteId: string) {
  const [q] = await db.select().from(quotes).where(and(eq(quotes.id, quoteId), eq(quotes.orgId, actor.orgId)));
  if (!q) throw new SalesError("Quote not found");
  if (q.status === "accepted") throw new SalesError(`${q.number} was accepted; the order made from it keeps it on record`);
  const [oc] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(salesOrders).where(eq(salesOrders.quoteId, quoteId));
  if (oc?.n) throw new SalesError(`${q.number} has an order made from it and cannot be deleted`);
  await db.delete(attachments).where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, "quote"), eq(attachments.entityId, quoteId)));
  await db.delete(quotes).where(eq(quotes.id, quoteId));
  await audit(db, { ...actor, action: "quote.delete", entityType: "quote", entityId: quoteId, data: { number: q.number, customerId: q.customerId, status: q.status } });
  return q;
}

/**
 * Remove an order nothing has happened on: nothing shipped or invoiced, and
 * nothing in the shop. Work orders made for it block the delete so nothing on
 * the floor is left pointing at a missing order.
 */
export async function deleteOrder(db: DbOrTx, actor: Actor, orderId: string) {
  const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!o) throw new SalesError("Order not found");
  if (["partially_shipped", "shipped", "invoiced", "closed"].includes(o.status)) {
    throw new SalesError(`${o.number} is ${o.status.replaceAll("_", " ")}. Cancel it instead of deleting`);
  }
  const [sc] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(shipments).where(eq(shipments.orderId, orderId));
  if (sc?.n) throw new SalesError(`${o.number} has shipments and cannot be deleted`);
  const [ic] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(invoices).where(eq(invoices.orderId, orderId));
  if (ic?.n) throw new SalesError(`${o.number} has invoices and cannot be deleted`);
  const lineIds = (await db.select({ id: salesOrderLines.id }).from(salesOrderLines).where(eq(salesOrderLines.orderId, orderId))).map((l) => l.id);
  if (lineIds.length) {
    const wos = await db.select({ number: workOrders.number }).from(workOrders).where(inArray(workOrders.salesOrderLineId, lineIds));
    if (wos.length) throw new SalesError(`${o.number} has work orders (${wos.map((w) => w.number).join(", ")}). Delete or cancel those first`);
  }
  await db.delete(attachments).where(and(eq(attachments.orgId, actor.orgId), eq(attachments.entityType, "order"), eq(attachments.entityId, orderId)));
  await db.delete(salesOrders).where(eq(salesOrders.id, orderId));
  await audit(db, { ...actor, action: "order.delete", entityType: "order", entityId: orderId, data: { number: o.number, customerId: o.customerId, status: o.status } });
  return o;
}

/** Mark sent quotes past their valid-until date as expired. */
export async function expireQuotes(db: DbOrTx, orgId: string, asOf: string) {
  const rows = await db
    .update(quotes)
    .set({ status: "expired", updatedAt: new Date() })
    .where(and(eq(quotes.orgId, orgId), eq(quotes.status, "sent"), sql`${quotes.validUntil} < ${asOf}`))
    .returning({ id: quotes.id });
  return rows.length;
}

/**
 * Accepting a quote creates the sales order with the same lines and prices.
 * Where a line was priced at more than one quantity, `qtys` names the one the
 * customer ordered (line id → quantity); it becomes the line's own and the
 * others stay beside it. A part not in Items yet becomes the part, with its
 * routing and material from the estimate; a charge with no part number becomes
 * a service item; drawings on the lines go to the parts.
 */
export async function acceptQuote(db: DbOrTx, actor: Actor, quoteId: string, customerPo?: string | null, opts: { qtys?: Record<string, number>; promisedDate?: string | null } = {}) {
  const [quote] = await db
    .select()
    .from(quotes)
    .where(and(eq(quotes.id, quoteId), eq(quotes.orgId, actor.orgId)));
  if (!quote) throw new SalesError("Quote not found");
  if (quote.convertedOrderId) throw new SalesError("Quote already converted");
  let lines = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, quoteId)).orderBy(asc(quoteLines.lineNo));
  let swapped = false;
  for (const l of lines) {
    const want = Number(opts.qtys?.[l.id] ?? l.qty);
    if (want === Number(l.qty)) continue;
    const b = l.breaks.find((x) => Number(x.qty) === want);
    if (!b) throw new SalesError(`Line ${l.lineNo} (${l.description}) was not quoted at ${want}.`);
    const own: QuoteBreak = { qty: Number(l.qty), unitPrice: Number(l.unitPrice), materialCost: Number(l.materialCost), laborCost: Number(l.laborCost), outsideCost: Number(l.outsideCost), overheadCost: Number(l.overheadCost) };
    const rest = [...l.breaks.filter((x) => x !== b), own].sort((x, y) => x.qty - y.qty);
    await db
      .update(quoteLines)
      .set({ qty: b.qty, unitPrice: b.unitPrice, materialCost: b.materialCost, laborCost: b.laborCost, outsideCost: b.outsideCost, overheadCost: b.overheadCost, breaks: rest, updatedAt: new Date() })
      .where(eq(quoteLines.id, l.id));
    swapped = true;
  }
  if (swapped) {
    lines = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, quoteId)).orderBy(asc(quoteLines.lineNo));
    const subtotal = lines.reduce((s, l) => s + lineAmount(Number(l.qty), Number(l.unitPrice), Number(l.discountPct)), 0);
    await db.update(quotes).set({ subtotal: round4(subtotal), updatedAt: new Date() }).where(eq(quotes.id, quoteId));
  }
  const toItem = new Map<string, string>();
  for (const l of lines) {
    if (!l.itemId) {
      l.itemId = l.partNo?.trim() ? await makePartFromLine(db, actor, l) : await chargeItemFor(db, actor, l);
      await db.update(quoteLines).set({ itemId: l.itemId, updatedAt: new Date() }).where(eq(quoteLines.id, l.id));
    }
    toItem.set(l.id, l.itemId);
  }
  await copyLineDrawings(db, actor.orgId, toItem);
  const maxLead = Math.max(0, ...lines.map((l) => l.leadTimeDays));
  const orderDate = new Date().toISOString().slice(0, 10);
  // The date given at the win (the schedule offers one); without it, the longest lead time quoted, from today.
  const promised = opts.promisedDate || new Date(Date.now() + maxLead * 86_400_000).toISOString().slice(0, 10);
  const order = await createOrder(db, actor, {
    customerId: quote.customerId,
    customerPo: customerPo ?? null,
    orderDate,
    promisedDate: promised,
    quoteId: quote.id,
    notes: quote.notes,
    discountPct: Number(quote.discountPct),
    lines: lines.map((l) => ({
      itemId: l.itemId!,
      description: l.description,
      qty: Number(l.qty),
      unitPrice: Number(l.unitPrice),
      discountPct: Number(l.discountPct),
      promisedDate: promised,
      notes: l.notes,
    })),
  });
  await db
    .update(quotes)
    .set({ status: "accepted", convertedOrderId: order.id, updatedAt: new Date() })
    .where(eq(quotes.id, quoteId));
  if (quote.leadId) await moveLead(db, actor.orgId, quote.leadId, "won", quote.customerId);
  await audit(db, { ...actor, action: "quote.accepted", entityType: "quote", entityId: quoteId, data: { orderId: order.id } });
  return order;
}

export type OrderLineInput = {
  itemId: string;
  description?: string | null;
  qty: number;
  unitPrice?: number | null;
  discountPct?: number | null;
  promisedDate?: string | null;
  notes?: string | null;
};

export type OrderHeaderInput = {
  customerId: string;
  customerPo?: string | null;
  program?: string | null;
  orderDate: string;
  promisedDate?: string | null;
  requestedDate?: string | null;
  notes?: string | null;
  internalNotes?: string | null;
  quoteId?: string | null;
  shipTo?: Address | null;
  shipVia?: string | null;
  freight?: number | null;
  discountPct?: number | null;
  termsDays?: number | null;
  salesRep?: string | null;
  /** Where it came from when not typed in the office: the order page, Shopify, the portal, the API. */
  source?: OrderSource;
  /** The outside system's id for the order, so it never arrives twice. */
  externalRef?: string | null;
};

async function loadCustomer(db: DbOrTx, actor: Actor, customerId: string) {
  const [cust] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, customerId), eq(customers.orgId, actor.orgId)));
  if (!cust) throw new SalesError("Customer not found");
  return cust;
}

/** Fill blank prices from the price list and blank discounts from the customer's standard discount. */
async function resolveOrderLines(db: DbOrTx, actor: Actor, cust: typeof customers.$inferSelect, date: string, lines: OrderLineInput[], fallbackPromised: string | null) {
  const itemRows = await db
    .select({ id: items.id, name: items.name, sku: items.sku, ownerCustomerId: items.ownerCustomerId })
    .from(items)
    .where(and(eq(items.orgId, actor.orgId), inArray(items.id, lines.map((l) => l.itemId))));
  const out = [];
  for (const [i, l] of lines.entries()) {
    const it = itemRows.find((r) => r.id === l.itemId);
    if (!it) throw new SalesError("Item not found on line " + (i + 1));
    if (it.ownerCustomerId) throw new SalesError(`Line ${i + 1}: ${it.sku} is a part a customer supplies. It is theirs, so it cannot be sold.`);
    if (!(Number(l.qty) > 0)) throw new SalesError(`Line ${i + 1}: quantity must be positive`);
    const unitPrice = l.unitPrice != null && Number(l.unitPrice) > 0 ? Number(l.unitPrice) : ((await resolveSalesPrice(db, actor.orgId, cust.id, l.itemId, Number(l.qty), date)) ?? 0);
    const discountPct = l.discountPct != null ? Number(l.discountPct) : Number(cust.discountPct ?? 0);
    out.push({
      orgId: actor.orgId,
      lineNo: i + 1,
      itemId: l.itemId,
      description: l.description?.trim() || it.name,
      qty: Number(l.qty),
      unitPrice: round4(unitPrice),
      discountPct,
      promisedDate: l.promisedDate ?? fallbackPromised,
      notes: l.notes ?? null,
    });
  }
  return out;
}

export async function createOrder(db: DbOrTx, actor: Actor, input: OrderHeaderInput & { lines: OrderLineInput[]; allowEmpty?: boolean }) {
  // A customer's PO sent through the portal arrives as a file: the draft waits for the office to type its lines.
  if (!input.lines.length && !input.allowEmpty) throw new SalesError("An order needs at least one line");
  const cust = await loadCustomer(db, actor, input.customerId);
  const lines = input.lines.length ? await resolveOrderLines(db, actor, cust, input.orderDate, input.lines, input.promisedDate ?? null) : [];
  const number = await nextNumber(db, actor.orgId, "order");
  const subtotal = round4(lines.reduce((s, l) => s + lineAmount(l.qty, l.unitPrice, l.discountPct), 0));
  const [order] = await db
    .insert(salesOrders)
    .values({
      orgId: actor.orgId,
      number,
      customerId: cust.id,
      customerPo: input.customerPo ?? null,
      program: input.program ?? null,
      orderDate: input.orderDate,
      promisedDate: input.promisedDate ?? null,
      requestedDate: input.requestedDate ?? null,
      notes: input.notes ?? null,
      internalNotes: input.internalNotes ?? null,
      quoteId: input.quoteId ?? null,
      shipTo: usableAddress(input.shipTo) ?? usableAddress(cust.shippingAddress),
      shipVia: input.shipVia ?? cust.shipVia ?? null,
      freight: round4(Number(input.freight ?? 0)),
      discountPct: Number(input.discountPct ?? 0),
      termsDays: input.termsDays ?? cust.termsDays,
      salesRep: input.salesRep ?? cust.salesRep ?? null,
      holdReason: cust.creditHold ? "Customer on credit hold" : null,
      subtotal,
      source: input.source ?? "office",
      externalRef: input.externalRef ?? null,
    })
    .returning();
  if (lines.length) await db.insert(salesOrderLines).values(lines.map((l) => ({ ...l, orderId: order.id })));
  await audit(db, { ...actor, action: "order.create", entityType: "order", entityId: order.id, data: input.source && input.source !== "office" ? { source: input.source, externalRef: input.externalRef ?? null } : undefined });
  return order;
}

/** Edit a draft order: header and lines are replaced. */
export async function updateDraftOrder(db: DbOrTx, actor: Actor, orderId: string, input: OrderHeaderInput & { lines: OrderLineInput[] }) {
  const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!o) throw new SalesError("Order not found");
  if (o.status !== "draft") throw new SalesError("Only draft orders can be edited this way; confirmed orders take line changes");
  if (!input.lines.length) throw new SalesError("An order needs at least one line");
  const cust = await loadCustomer(db, actor, input.customerId);
  const lines = await resolveOrderLines(db, actor, cust, input.orderDate, input.lines, input.promisedDate ?? null);
  const subtotal = round4(lines.reduce((s, l) => s + lineAmount(l.qty, l.unitPrice, l.discountPct), 0));
  await db.delete(salesOrderLines).where(eq(salesOrderLines.orderId, o.id));
  await db.insert(salesOrderLines).values(lines.map((l) => ({ ...l, orderId: o.id })));
  await db
    .update(salesOrders)
    .set({
      customerId: cust.id,
      customerPo: input.customerPo ?? null,
      program: input.program ?? null,
      orderDate: input.orderDate,
      promisedDate: input.promisedDate ?? null,
      requestedDate: input.requestedDate ?? null,
      notes: input.notes ?? null,
      internalNotes: input.internalNotes ?? null,
      shipTo: input.shipTo ?? o.shipTo,
      shipVia: input.shipVia ?? null,
      freight: round4(Number(input.freight ?? 0)),
      discountPct: Number(input.discountPct ?? 0),
      termsDays: input.termsDays ?? o.termsDays,
      salesRep: input.salesRep ?? null,
      subtotal,
      updatedAt: new Date(),
    })
    .where(eq(salesOrders.id, o.id));
  await audit(db, { ...actor, action: "order.update", entityType: "order", entityId: o.id });
}

/** Header changes on a confirmed order are allowed and logged. */
export async function updateOrderHeader(
  db: DbOrTx,
  actor: Actor,
  orderId: string,
  patch: { customerPo?: string | null; promisedDate?: string | null; requestedDate?: string | null; shipTo?: Address | null; shipVia?: string | null; freight?: number | null; notes?: string | null; internalNotes?: string | null; program?: string | null; salesRep?: string | null },
  reason: string,
) {
  const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!o) throw new SalesError("Order not found");
  if (["cancelled", "closed"].includes(o.status)) throw new SalesError(`A ${o.status} order cannot be changed`);
  const set = {
    customerPo: patch.customerPo === undefined ? o.customerPo : patch.customerPo,
    promisedDate: patch.promisedDate === undefined ? o.promisedDate : patch.promisedDate,
    requestedDate: patch.requestedDate === undefined ? o.requestedDate : patch.requestedDate,
    shipTo: patch.shipTo === undefined ? o.shipTo : patch.shipTo,
    shipVia: patch.shipVia === undefined ? o.shipVia : patch.shipVia,
    freight: patch.freight === undefined || patch.freight === null ? o.freight : round4(Number(patch.freight)),
    notes: patch.notes === undefined ? o.notes : patch.notes,
    internalNotes: patch.internalNotes === undefined ? o.internalNotes : patch.internalNotes,
    program: patch.program === undefined ? o.program : patch.program,
    salesRep: patch.salesRep === undefined ? o.salesRep : patch.salesRep,
    updatedAt: new Date(),
  };
  await db.update(salesOrders).set(set).where(eq(salesOrders.id, o.id));
  // A new promise date goes with the open lines that carried the old one, and the jobs making them: the schedule goes by a job's due date.
  if (patch.promisedDate && patch.promisedDate !== o.promisedDate) {
    const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, o.id));
    for (const l of lines) {
      if (Number(l.qty) - Number(l.qtyShipped) - Number(l.qtyCancelled) <= 0 || (l.promisedDate && l.promisedDate !== o.promisedDate)) continue;
      await db.update(salesOrderLines).set({ promisedDate: patch.promisedDate, updatedAt: new Date() }).where(eq(salesOrderLines.id, l.id));
      await db
        .update(workOrders)
        .set({ dueDate: patch.promisedDate, updatedAt: new Date() })
        .where(and(eq(workOrders.salesOrderLineId, l.id), inArray(workOrders.status, ["planned", "released", "in_progress"]), l.promisedDate ? or(eq(workOrders.dueDate, l.promisedDate), isNull(workOrders.dueDate)) : undefined));
    }
  }
  if (o.status !== "draft") {
    const changed = Object.entries(patch).filter(([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify((o as Record<string, unknown>)[k]));
    await db.insert(orderChanges).values({
      orgId: actor.orgId,
      orderId: o.id,
      userId: actor.userId,
      description: `Header: ${reason}`,
      data: { changed: Object.fromEntries(changed.map(([k, v]) => [k, { before: (o as Record<string, unknown>)[k], after: v }])) },
    });
  }
}

/** Promise an order for a day: on the order, on every line still open, and on the jobs making them. Logged as a change. */
export async function promiseOrder(db: DbOrTx, actor: Actor, orderId: string, date: string, reason = "promise date from the schedule") {
  const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!o) throw new SalesError("Order not found");
  if (["cancelled", "closed", "shipped", "invoiced"].includes(o.status)) throw new SalesError(`A ${o.status} order has nothing left to promise`);
  await db.update(salesOrders).set({ promisedDate: date, updatedAt: new Date() }).where(eq(salesOrders.id, o.id));
  const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, o.id));
  const open = lines.filter((l) => Number(l.qty) - Number(l.qtyShipped) - Number(l.qtyCancelled) > 0).map((l) => l.id);
  if (open.length) {
    await db.update(salesOrderLines).set({ promisedDate: date, updatedAt: new Date() }).where(inArray(salesOrderLines.id, open));
    await db
      .update(workOrders)
      .set({ dueDate: date, updatedAt: new Date() })
      .where(and(inArray(workOrders.salesOrderLineId, open), inArray(workOrders.status, ["planned", "released", "in_progress"])));
  }
  if (o.status !== "draft") {
    await db.insert(orderChanges).values({ orgId: actor.orgId, orderId: o.id, userId: actor.userId, description: `Header: ${reason}`, data: { changed: { promisedDate: { before: o.promisedDate, after: date } } } });
  }
  await audit(db, { ...actor, action: "order.promise", entityType: "order", entityId: o.id, data: { date } });
}

/** Add a line to a confirmed order; logged as a change. */
export async function addOrderLine(db: DbOrTx, actor: Actor, orderId: string, line: OrderLineInput, reason: string) {
  const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!o) throw new SalesError("Order not found");
  if (["cancelled", "closed", "invoiced"].includes(o.status)) throw new SalesError(`Lines cannot be added to a ${o.status} order`);
  const cust = await loadCustomer(db, actor, o.customerId);
  const [{ n }] = await db.select({ n: sql<number>`coalesce(max(${salesOrderLines.lineNo}), 0)::int` }).from(salesOrderLines).where(eq(salesOrderLines.orderId, o.id));
  const [resolved] = await resolveOrderLines(db, actor, cust, o.orderDate, [line], o.promisedDate);
  const [row] = await db
    .insert(salesOrderLines)
    .values({ ...resolved, lineNo: Number(n) + 1, orderId: o.id })
    .returning();
  await recomputeOrderTotals(db, actor.orgId, o.id);
  if (o.status !== "draft") {
    await db.insert(orderChanges).values({ orgId: actor.orgId, orderId: o.id, userId: actor.userId, description: `Line ${row.lineNo} added: ${reason}`, data: { line: { itemId: row.itemId, qty: row.qty, unitPrice: row.unitPrice } } });
  }
  await recomputeOrderStatus(db, actor.orgId, o.id);
  return row;
}

/** Cancel the unshipped balance of a line; logged. */
export async function cancelOrderLine(db: DbOrTx, actor: Actor, lineId: string, reason: string) {
  const [line] = await db.select().from(salesOrderLines).where(and(eq(salesOrderLines.id, lineId), eq(salesOrderLines.orgId, actor.orgId)));
  if (!line) throw new SalesError("Line not found");
  const open = round4(Number(line.qty) - Number(line.qtyShipped) - Number(line.qtyCancelled));
  if (open <= 0) throw new SalesError("Nothing open on this line");
  await db.update(salesOrderLines).set({ qtyCancelled: round4(Number(line.qtyCancelled) + open), updatedAt: new Date() }).where(eq(salesOrderLines.id, line.id));
  await recomputeOrderTotals(db, actor.orgId, line.orderId);
  await db.insert(orderChanges).values({ orgId: actor.orgId, orderId: line.orderId, userId: actor.userId, description: `Line ${line.lineNo}: ${open} cancelled. ${reason}` });
  await recomputeOrderStatus(db, actor.orgId, line.orderId);
}

/** Open receivables for a customer, for credit checks. */
export async function openReceivables(db: DbOrTx, orgId: string, customerId: string) {
  const [row] = await db
    .select({ open: sql<number>`coalesce(sum(${invoices.total} - ${invoices.amountPaid}), 0)`.mapWith(Number) })
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), eq(invoices.customerId, customerId), eq(invoices.status, "issued")));
  return row?.open ?? 0;
}

export async function confirmOrder(db: DbOrTx, actor: Actor, orderId: string, opts: { overrideCredit?: boolean } = {}) {
  const [o] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!o) throw new SalesError("Order not found");
  if (o.status !== "draft") throw new SalesError("Only draft orders can be confirmed");
  const [line] = await db.select({ id: salesOrderLines.id }).from(salesOrderLines).where(eq(salesOrderLines.orderId, o.id)).limit(1);
  if (!line) throw new SalesError("Add the lines before confirming: this order has none yet.");
  const cust = await loadCustomer(db, actor, o.customerId);
  if (!opts.overrideCredit) {
    if (cust.creditHold) {
      await db.update(salesOrders).set({ holdReason: "Customer on credit hold", updatedAt: new Date() }).where(eq(salesOrders.id, o.id));
      throw new SalesError(`${cust.name} is on credit hold. An owner can override below.`);
    }
    if (Number(cust.creditLimit) > 0) {
      const open = await openReceivables(db, actor.orgId, cust.id);
      if (open + Number(o.subtotal) > Number(cust.creditLimit)) {
        const reason = `Credit limit: ${(open + Number(o.subtotal)).toFixed(2)} open against ${Number(cust.creditLimit).toFixed(2)}`;
        await db.update(salesOrders).set({ holdReason: reason, updatedAt: new Date() }).where(eq(salesOrders.id, o.id));
        throw new SalesError(`${reason}. An owner can override below.`);
      }
    }
  }
  await db.update(salesOrders).set({ status: "confirmed", holdReason: null, updatedAt: new Date() }).where(eq(salesOrders.id, orderId));
  await audit(db, { ...actor, action: "order.confirm", entityType: "order", entityId: orderId, data: opts.overrideCredit ? { creditOverride: true } : undefined });
}

export async function cancelOrder(db: DbOrTx, actor: Actor, orderId: string, reason: string) {
  const [o] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, actor.orgId)));
  if (!o) throw new SalesError("Order not found");
  if (["shipped", "invoiced", "closed"].includes(o.status)) throw new SalesError("Shipped orders cannot be cancelled");
  await db.update(salesOrders).set({ status: "cancelled", updatedAt: new Date() }).where(eq(salesOrders.id, orderId));
  await db.insert(orderChanges).values({ orgId: actor.orgId, orderId, userId: actor.userId, description: `Cancelled: ${reason}` });
  await audit(db, { ...actor, action: "order.cancel", entityType: "order", entityId: orderId, data: { reason } });
}

/** Change after confirmation: logged, never silent. */
export async function changeOrderLine(
  db: DbOrTx,
  actor: Actor,
  lineId: string,
  patch: { qty?: number; unitPrice?: number; promisedDate?: string | null; discountPct?: number },
  reason: string,
) {
  const [line] = await db
    .select()
    .from(salesOrderLines)
    .where(and(eq(salesOrderLines.id, lineId), eq(salesOrderLines.orgId, actor.orgId)));
  if (!line) throw new SalesError("Line not found");
  if (patch.qty !== undefined && patch.qty < Number(line.qtyShipped)) {
    throw new SalesError(`Cannot reduce below ${line.qtyShipped} already shipped`);
  }
  await db
    .update(salesOrderLines)
    .set({
      qty: patch.qty ?? line.qty,
      unitPrice: patch.unitPrice ?? line.unitPrice,
      discountPct: patch.discountPct ?? line.discountPct,
      promisedDate: patch.promisedDate === undefined ? line.promisedDate : patch.promisedDate,
      updatedAt: new Date(),
    })
    .where(eq(salesOrderLines.id, lineId));
  await recomputeOrderTotals(db, actor.orgId, line.orderId);
  await db.insert(orderChanges).values({
    orgId: actor.orgId,
    orderId: line.orderId,
    userId: actor.userId,
    description: `Line ${line.lineNo}: ${reason}`,
    data: { before: { qty: line.qty, unitPrice: line.unitPrice, discountPct: line.discountPct, promisedDate: line.promisedDate }, after: patch },
  });
}

export async function recomputeOrderTotals(db: DbOrTx, orgId: string, orderId: string) {
  const lines = await db.select().from(salesOrderLines).where(and(eq(salesOrderLines.orderId, orderId), eq(salesOrderLines.orgId, orgId)));
  const subtotal = lines.reduce((s, l) => s + lineAmount(Number(l.qty) - Number(l.qtyCancelled), Number(l.unitPrice), Number(l.discountPct)), 0);
  await db.update(salesOrders).set({ subtotal: round4(subtotal) }).where(eq(salesOrders.id, orderId));
}

/** Derive the order status from its lines (called after ship / invoice / WO events). */
export async function recomputeOrderStatus(db: DbOrTx, orgId: string, orderId: string) {
  const [o] = await db.select().from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, orgId)));
  if (!o || ["draft", "cancelled", "closed"].includes(o.status)) return;
  const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, orderId));
  const totalQty = lines.reduce((s, l) => s + Number(l.qty) - Number(l.qtyCancelled), 0);
  const shipped = lines.reduce((s, l) => s + Number(l.qtyShipped), 0);
  const invoiced = lines.reduce((s, l) => s + Number(l.qtyInvoiced), 0);
  let status = o.status;
  if (invoiced >= totalQty - 1e-9 && totalQty > 0) status = "invoiced";
  else if (shipped >= totalQty - 1e-9 && totalQty > 0) status = "shipped";
  else if (shipped > 0) status = "partially_shipped";
  else if (o.status === "in_production") status = "in_production";
  else status = "confirmed";
  if (status !== o.status) await db.update(salesOrders).set({ status, updatedAt: new Date() }).where(eq(salesOrders.id, orderId));
}

export async function listOrders(db: DbOrTx, orgId: string, filter: { status?: string; customerId?: string; q?: string; program?: string } | string = {}) {
  const f = typeof filter === "string" ? { status: filter } : filter;
  const conds = [eq(salesOrders.orgId, orgId)];
  if (f.status === "open") conds.push(inArray(salesOrders.status, ["confirmed", "in_production", "partially_shipped"]));
  else if (f.status) conds.push(eq(salesOrders.status, f.status as (typeof salesOrders.status.enumValues)[number]));
  if (f.customerId) conds.push(eq(salesOrders.customerId, f.customerId));
  if (f.program) conds.push(eq(salesOrders.program, f.program));
  if (f.q) conds.push(or(ilike(salesOrders.number, `%${f.q}%`), ilike(customers.name, `%${f.q}%`), ilike(salesOrders.customerPo, `%${f.q}%`), ilike(salesOrders.program, `%${f.q}%`))!);
  return db
    .select({
      id: salesOrders.id,
      number: salesOrders.number,
      status: salesOrders.status,
      orderDate: salesOrders.orderDate,
      promisedDate: salesOrders.promisedDate,
      requestedDate: salesOrders.requestedDate,
      customerPo: salesOrders.customerPo,
      program: salesOrders.program,
      subtotal: salesOrders.subtotal,
      holdReason: salesOrders.holdReason,
      customerName: customers.name,
      customerId: customers.id,
    })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(...conds))
    .orderBy(desc(salesOrders.orderDate), desc(salesOrders.number));
}

export async function listQuotes(db: DbOrTx, orgId: string, filter: { status?: string; customerId?: string; q?: string } = {}) {
  const conds = [eq(quotes.orgId, orgId)];
  if (filter.status) conds.push(eq(quotes.status, filter.status as (typeof quotes.status.enumValues)[number]));
  if (filter.customerId) conds.push(eq(quotes.customerId, filter.customerId));
  if (filter.q) conds.push(or(ilike(quotes.number, `%${filter.q}%`), ilike(customers.name, `%${filter.q}%`), ilike(quotes.customerRfq, `%${filter.q}%`))!);
  return db
    .select({ q: quotes, customerName: customers.name })
    .from(quotes)
    .innerJoin(customers, eq(customers.id, quotes.customerId))
    .where(and(...conds))
    .orderBy(desc(quotes.quoteDate), desc(quotes.number));
}
