import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { contacts, customers, inventoryTransactions, items, locations, orgs, salesOrderLines, salesOrders, type Address, type OrderSource } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { nextNumber } from "@/lib/numbering";
import { round4, today } from "@/lib/money";
import { randomToken } from "@/lib/secrets";
import { ownerOf } from "@/modules/integrations/service";
import { createOrder, type OrderLineInput } from "@/modules/sales/service";
import { documentLink, sendMessage } from "@/modules/messages/service";
import { resendSender, type Sender } from "@/modules/messages/provider";

export class WebOrderError extends Error {}

type Actor = { orgId: string; userId: string };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type WebCustomerInput = { company?: string | null; name?: string | null; email: string; phone?: string | null; address?: Address | null };

/**
 * The customer behind an order from outside: the one whose email matches (on
 * the customer or one of its contacts), else a new customer with the person
 * as its contact. Terms and the rest come from the company's defaults.
 */
export async function findOrCreateWebCustomer(db: DbOrTx, actor: Actor, input: WebCustomerInput) {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new WebOrderError("A valid email address is needed for the order.");
  const [direct] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.orgId, actor.orgId), sql`lower(${customers.email}) = ${email}`))
    .orderBy(asc(customers.createdAt))
    .limit(1);
  if (direct) return { customer: direct, created: false };
  const [viaContact] = await db
    .select({ c: customers })
    .from(contacts)
    .innerJoin(customers, eq(customers.id, contacts.partyId))
    .where(and(eq(contacts.orgId, actor.orgId), eq(contacts.partyType, "customer"), sql`lower(${contacts.email}) = ${email}`))
    .limit(1);
  if (viaContact) return { customer: viaContact.c, created: false };
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const name = input.company?.trim() || input.name?.trim() || email;
  const [customer] = await db
    .insert(customers)
    .values({
      orgId: actor.orgId,
      code: await nextNumber(db, actor.orgId, "customer"),
      name,
      email,
      phone: input.phone?.trim() || null,
      termsDays: org?.settings.defaultTermsDays ?? 30,
      billingAddress: input.address ?? null,
      shippingAddress: input.address ?? null,
      notes: "Came in with an order from outside.",
    })
    .returning();
  if (input.name?.trim())
    await db.insert(contacts).values({ orgId: actor.orgId, partyType: "customer", partyId: customer.id, name: input.name.trim(), email, phone: input.phone?.trim() || null, primary: true });
  await audit(db, { ...actor, action: "customer.create", entityType: "customer", entityId: customer.id, data: { from: "web" } });
  return { customer, created: true };
}

/** What a product can be promised from: on the shelf less what open orders (and orders waiting to be confirmed) still need. */
export async function availableToSell(db: DbOrTx, orgId: string, itemIds: string[]) {
  const out = new Map<string, number>(itemIds.map((id) => [id, 0]));
  if (!itemIds.length) return out;
  const shelf = await db
    .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
    .from(inventoryTransactions)
    .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
    .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.itemId, itemIds), eq(locations.type, "stock")))
    .groupBy(inventoryTransactions.itemId);
  for (const s of shelf) out.set(s.itemId, s.qty);
  const promised = await db
    .select({
      itemId: salesOrderLines.itemId,
      qty: sql<number>`coalesce(sum(${salesOrderLines.qty} - ${salesOrderLines.qtyShipped} - ${salesOrderLines.qtyCancelled}), 0)`.mapWith(Number),
    })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
    .where(
      and(
        eq(salesOrderLines.orgId, orgId),
        inArray(salesOrderLines.itemId, itemIds),
        sql`(${salesOrders.status} in ('confirmed', 'in_production', 'partially_shipped') or (${salesOrders.status} = 'draft' and ${salesOrders.source} <> 'office'))`,
      ),
    )
    .groupBy(salesOrderLines.itemId);
  for (const p of promised) out.set(p.itemId, (out.get(p.itemId) ?? 0) - Math.max(0, p.qty));
  for (const [k, v] of out) out.set(k, Math.max(0, Math.floor(round4(v))));
  return out;
}

/** Which company an order page address belongs to (looked up across companies, before the fence). */
export async function orderPageOrg(db: DbOrTx, key: string) {
  if (!/^[\w-]{8,64}$/.test(key)) return null;
  const rows = await db.select({ id: orgs.id, name: orgs.name, settings: orgs.settings }).from(orgs);
  return rows.find((o) => o.settings.orderPage?.enabled && o.settings.orderPage.key === key) ?? null;
}

/** The company's public order page: on when switched on, at /order/<key>. Under the fence only its own company is visible. */
export async function orderPageFor(db: DbOrTx, key: string) {
  const org = await orderPageOrg(db, key);
  if (!org) return null;
  const products = await db
    .select({ id: items.id, sku: items.sku, name: items.name, description: items.description, uom: items.uom, price: items.salesPrice, category: items.category })
    .from(items)
    .where(and(eq(items.orgId, org.id), eq(items.soldOnline, true), eq(items.status, "active")))
    .orderBy(asc(items.category), asc(items.name));
  const stock = org.settings.orderPage?.showStock ? await availableToSell(db, org.id, products.map((p) => p.id)) : null;
  return { org, products: products.map((p) => ({ ...p, price: Number(p.price), available: stock?.get(p.id) ?? null })) };
}

export function newOrderPageKey() {
  return randomToken(9);
}

export type WebOrderInput = WebCustomerInput & {
  lines: { itemId: string; qty: number }[];
  customerPo?: string | null;
  neededBy?: string | null;
  notes?: string | null;
  /** A key from the page, so pressing Send twice makes one order. */
  nonce: string;
};

/** An order placed on the order page: a draft for the office to confirm, the customer matched or made. */
export async function placeWebOrder(db: DbOrTx, key: string, input: WebOrderInput, sender: Sender | null = resendSender()) {
  const page = await orderPageFor(db, key);
  if (!page) throw new WebOrderError("This order page is not taking orders.");
  const orgId = page.org.id;
  const actor = { orgId, userId: await ownerOf(db, orgId) };
  const wanted = input.lines.filter((l) => Number(l.qty) > 0);
  if (!wanted.length) throw new WebOrderError("Put a quantity against at least one product.");
  const offered = new Map(page.products.map((p) => [p.id, p]));
  for (const l of wanted) {
    if (!offered.has(l.itemId)) throw new WebOrderError("A product on the order is no longer offered. Reload the page.");
    if (!Number.isFinite(Number(l.qty)) || Number(l.qty) > 100_000) throw new WebOrderError("Check the quantities.");
  }
  const externalRef = `web:${input.nonce.slice(0, 40)}`;
  const [already] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.source, "web"), eq(salesOrders.externalRef, externalRef)));
  if (already) return { order: already, duplicate: true };
  const [recent] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.source, "web"), sql`lower(${customers.email}) = ${input.email.trim().toLowerCase()}`, sql`${salesOrders.createdAt} > now() - interval '1 hour'`));
  if ((recent?.n ?? 0) >= 5) throw new WebOrderError("Several orders have just come from this address. Call or email us to add to them.");
  const { customer } = await findOrCreateWebCustomer(db, actor, input);
  const lines: OrderLineInput[] = wanted.map((l) => ({ itemId: l.itemId, qty: Number(l.qty), unitPrice: offered.get(l.itemId)!.price || null }));
  const order = await createOrder(db, actor, {
    customerId: customer.id,
    customerPo: input.customerPo?.trim() || null,
    orderDate: today(),
    requestedDate: input.neededBy || null,
    shipTo: input.address ?? null,
    notes: input.notes?.trim() || null,
    internalNotes: `Placed on the order page by ${input.name?.trim() || input.email}${input.phone ? `, ${input.phone}` : ""}.`,
    lines,
    source: "web",
    externalRef,
  });
  const html = `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23;max-width:560px"><p>Thank you. We have your order ${order.number} and will confirm it shortly.</p><p><a href="${documentLink(orgId, "order", order.id)}">See the order</a></p><p>${page.org.name}</p></div>`;
  await sendMessage(db, actor, { kind: "order", entityType: "order", entityId: order.id, to: input.email.trim(), subject: `We have your order ${order.number}`, html, text: `Thank you. We have your order ${order.number} and will confirm it shortly.\n\n${page.org.name}` }, sender).catch(() => null);
  return { order, duplicate: false };
}

/** Orders that arrived from outside and wait for the office: for Today. */
export async function ordersFromOutside(db: DbOrTx, orgId: string) {
  return db
    .select({ id: salesOrders.id, number: salesOrders.number, source: salesOrders.source, customerPo: salesOrders.customerPo, orderDate: salesOrders.orderDate, subtotal: salesOrders.subtotal, customer: customers.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.status, "draft"), inArray(salesOrders.source, ["web", "shopify", "portal", "api"] as OrderSource[])))
    .orderBy(asc(salesOrders.createdAt));
}

export const SOURCE_WORDS: Record<string, string> = { web: "order page", shopify: "Shopify", portal: "portal", api: "API", office: "office", document: "customer's PO" };
