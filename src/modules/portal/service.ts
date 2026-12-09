import { and, desc, eq, gt, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { attachments, contacts, customers, invoices, orgs, portalLinks, quotes, salesOrderLines, salesOrders, shipmentLabels, shipments } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { appUrl } from "@/lib/env";
import { randomToken, sha256 } from "@/lib/secrets";
import { today } from "@/lib/money";
import { ownerOf } from "@/modules/integrations/service";
import { createOrder } from "@/modules/sales/service";
import { documentToken, sendMessage } from "@/modules/messages/service";
import { resendSender, type Sender } from "@/modules/messages/provider";
import { storeFile } from "@/modules/documents/storage";
import { PORTAL_DAYS, portalToken, readPortalToken, type PortalClaim } from "./token";

export class PortalError extends Error {}

const LINK_MINUTES = 60;
const OFFICE_LINK_DAYS = 7;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The addresses that may sign in for a customer: its own and its contacts'. */
async function addressesOf(db: DbOrTx, orgId: string, customerId: string) {
  const [c] = await db.select({ email: customers.email }).from(customers).where(and(eq(customers.id, customerId), eq(customers.orgId, orgId)));
  const people = await db
    .select({ email: contacts.email })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.partyType, "customer"), eq(contacts.partyId, customerId)));
  return [c?.email, ...people.map((p) => p.email)].filter((e): e is string => !!e && EMAIL.test(e.trim())).map((e) => e.trim().toLowerCase());
}

export async function createPortalLink(db: DbOrTx, input: { orgId: string; customerId: string; email: string; createdBy?: string | null; minutes?: number }) {
  const token = randomToken(24);
  await db.insert(portalLinks).values({
    orgId: input.orgId,
    customerId: input.customerId,
    email: input.email.trim().toLowerCase(),
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + (input.minutes ?? LINK_MINUTES) * 60_000),
    createdBy: input.createdBy ?? null,
  });
  return { token, url: `${appUrl()}/portal/in/${token}` };
}

/**
 * Someone typed their email on the portal's sign-in page. Every company with
 * the portal on that knows the address (on a customer or one of its contacts)
 * sends a sign-in link, from its own sender. The page says the same whether
 * any did, so it cannot be used to find out who is a customer of whom.
 */
export async function requestPortalLinks(db: DbOrTx, rawEmail: string, sender: Sender | null = resendSender()) {
  const email = rawEmail.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new PortalError("Type the email address you get our invoices at.");
  const [recent] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(portalLinks)
    .where(and(eq(portalLinks.email, email), gt(portalLinks.createdAt, new Date(Date.now() - 3_600_000))));
  if ((recent?.n ?? 0) >= 5) return 0;
  const direct = await db
    .select({ orgId: customers.orgId, customerId: customers.id })
    .from(customers)
    .where(and(sql`lower(${customers.email}) = ${email}`, eq(customers.active, true)));
  const viaContacts = await db
    .select({ orgId: customers.orgId, customerId: customers.id })
    .from(contacts)
    .innerJoin(customers, eq(customers.id, contacts.partyId))
    .where(and(sql`lower(${contacts.email}) = ${email}`, eq(contacts.partyType, "customer"), eq(customers.active, true)));
  const pairs = [...new Map([...direct, ...viaContacts].map((p) => [`${p.orgId}:${p.customerId}`, p])).values()];
  let sent = 0;
  for (const p of pairs) {
    const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, p.orgId));
    if (!org?.settings.portal?.enabled) continue;
    const { url } = await createPortalLink(db, { orgId: p.orgId, customerId: p.customerId, email });
    const userId = await ownerOf(db, p.orgId);
    const html = `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23;max-width:560px"><p>Here is your link to ${esc(org.name)}'s customer portal: your orders, shipments, invoices and statement.</p><p style="margin:16px 0"><a href="${esc(url)}" style="background:#0f7b6c;color:#fff;padding:10px 16px;border-radius:4px;text-decoration:none">Sign in</a></p><p style="color:#555">It works once, for the next hour. If you did not ask for it, ignore this email.</p><p>${esc(org.name)}</p></div>`;
    await sendMessage(db, { orgId: p.orgId, userId }, { kind: "portal", entityType: "customer", entityId: p.customerId, to: email, subject: `Your sign-in link for ${org.name}`, html, text: `Sign in to ${org.name}'s customer portal: ${url}\nIt works once, for the next hour.` }, sender).catch(() => null);
    sent++;
  }
  return sent;
}

/** A link from an email: used once, within its time. */
export async function redeemPortalLink(db: DbOrTx, token: string) {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const [link] = await db
    .update(portalLinks)
    .set({ usedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(portalLinks.tokenHash, sha256(token)), isNull(portalLinks.usedAt), gt(portalLinks.expiresAt, new Date())))
    .returning();
  if (!link) return null;
  return { orgId: link.orgId, customerId: link.customerId, email: link.email };
}

/** Peek at a link without using it, for the page that asks the person to press Sign in. */
export async function peekPortalLink(db: DbOrTx, token: string) {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const [row] = await db
    .select({ email: portalLinks.email, usedAt: portalLinks.usedAt, expiresAt: portalLinks.expiresAt, org: orgs.name, customer: customers.name })
    .from(portalLinks)
    .innerJoin(orgs, eq(orgs.id, portalLinks.orgId))
    .innerJoin(customers, eq(customers.id, portalLinks.customerId))
    .where(eq(portalLinks.tokenHash, sha256(token)));
  if (!row) return null;
  return { ...row, usable: !row.usedAt && row.expiresAt > new Date() };
}

export function portalCookieFor(claim: Omit<PortalClaim, "expires">) {
  const expires = Date.now() + PORTAL_DAYS * 86_400_000;
  return { value: portalToken({ ...claim, expires }), expires: new Date(expires) };
}

/** Who the cookie says is signed in, checked against the company and the customer now. */
export async function portalWho(db: DbOrTx, token: string | undefined | null) {
  const claim = readPortalToken(token);
  if (!claim) return null;
  const [row] = await db
    .select({ customer: customers, org: { id: orgs.id, name: orgs.name, settings: orgs.settings } })
    .from(customers)
    .innerJoin(orgs, eq(orgs.id, customers.orgId))
    .where(and(eq(customers.id, claim.customerId), eq(customers.orgId, claim.orgId)));
  if (!row || !row.customer.active) return null;
  // The office's preview works before the portal is switched on; a customer's sign-in does not.
  if (!claim.preview) {
    if (!row.org.settings.portal?.enabled) return null;
    if (!(await addressesOf(db, claim.orgId, claim.customerId)).includes(claim.email.toLowerCase())) return null;
  }
  return { ...claim, customer: row.customer, org: row.org };
}

const docPath = (orgId: string, kind: "quote" | "order" | "invoice" | "statement", id: string) => `/d/${documentToken(orgId, kind, id)}`;

/** The portal's home: what is open, what has shipped, what is owed. */
export async function portalOverview(db: DbOrTx, orgId: string, customerId: string) {
  const orders = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.customerId, customerId), notInArray(salesOrders.status, ["cancelled"])))
    .orderBy(desc(salesOrders.orderDate), desc(salesOrders.number))
    .limit(25);
  const ships = await db
    .select({ s: shipments, orderNumber: salesOrders.number })
    .from(shipments)
    .innerJoin(salesOrders, eq(salesOrders.id, shipments.orderId))
    .where(and(eq(shipments.orgId, orgId), eq(shipments.customerId, customerId), eq(shipments.status, "shipped")))
    .orderBy(desc(shipments.shippedAt))
    .limit(10);
  const labels = ships.length
    ? await db
        .select()
        .from(shipmentLabels)
        .where(and(inArray(shipmentLabels.shipmentId, ships.map((s) => s.s.id)), notInArray(shipmentLabels.status, ["voided"])))
    : [];
  const invs = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), eq(invoices.customerId, customerId), or(eq(invoices.status, "issued"), and(eq(invoices.status, "paid"), gt(invoices.issueDate, new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10))))))
    .orderBy(desc(invoices.issueDate))
    .limit(25);
  const qs = await db
    .select()
    .from(quotes)
    .where(and(eq(quotes.orgId, orgId), eq(quotes.customerId, customerId), eq(quotes.status, "sent")))
    .orderBy(desc(quotes.quoteDate))
    .limit(10);
  const open = invs.filter((i) => i.status === "issued");
  return {
    orders: orders.map((o) => ({ ...o, href: `/portal/orders/${o.id}`, print: docPath(orgId, "order", o.id) })),
    shipments: ships.map((s) => ({ ...s.s, orderNumber: s.orderNumber, label: labels.find((l) => l.shipmentId === s.s.id) ?? null })),
    invoices: invs.map((i) => ({ ...i, open: Math.round((Number(i.total) - Number(i.amountPaid)) * 100) / 100, href: docPath(orgId, "invoice", i.id) })),
    quotes: qs.map((q) => ({ ...q, href: docPath(orgId, "quote", q.id) })),
    owed: Math.round(open.reduce((s, i) => s + Number(i.total) - Number(i.amountPaid), 0) * 100) / 100,
    overdue: open.filter((i) => i.dueDate && i.dueDate < today()).length,
    statement: docPath(orgId, "statement", customerId),
  };
}

/** One order as the customer sees it: the lines, what has shipped with tracking, the invoices. */
export async function portalOrder(db: DbOrTx, orgId: string, customerId: string, orderId: string) {
  const [o] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, orgId), eq(salesOrders.customerId, customerId)));
  if (!o) return null;
  const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, o.id)).orderBy(salesOrderLines.lineNo);
  const ships = await db.select().from(shipments).where(and(eq(shipments.orderId, o.id), eq(shipments.status, "shipped"))).orderBy(desc(shipments.shippedAt));
  const labels = ships.length ? await db.select().from(shipmentLabels).where(and(inArray(shipmentLabels.shipmentId, ships.map((s) => s.id)), notInArray(shipmentLabels.status, ["voided"]))) : [];
  const shipIds = ships.map((s) => s.id);
  const invs = shipIds.length ? await db.select().from(invoices).where(and(eq(invoices.orgId, orgId), inArray(invoices.shipmentId, shipIds))) : [];
  const files = await db
    .select({ filename: attachments.filename, createdAt: attachments.createdAt })
    .from(attachments)
    .where(and(eq(attachments.orgId, orgId), eq(attachments.entityType, "order"), eq(attachments.entityId, o.id), eq(attachments.kind, "customer-po")));
  return {
    order: o,
    print: docPath(orgId, "order", o.id),
    lines,
    shipments: ships.map((s) => ({ ...s, label: labels.find((l) => l.shipmentId === s.id) ?? null })),
    invoices: invs.map((i) => ({ ...i, open: Math.round((Number(i.total) - Number(i.amountPaid)) * 100) / 100, href: docPath(orgId, "invoice", i.id) })),
    files,
  };
}

export const PO_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/heic", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel", "text/csv"];
export const PO_MAX_BYTES = 10 * 1024 * 1024;

/**
 * A customer sends a purchase order through the portal: it arrives as a draft
 * order with their PO number, the file attached and a note saying who sent it.
 * A PDF (or a photo, with the AI reader) is then read for the draft; the
 * office looks at the reading, or types the lines in, and confirms.
 */
export async function submitPortalPo(db: DbOrTx, who: { orgId: string; customerId: string; email: string }, input: { poNumber: string; neededBy?: string | null; note?: string | null; file: { name: string; type: string; data: Buffer } }) {
  const po = input.poNumber.trim();
  if (!po) throw new PortalError("Give your PO number.");
  if (!input.file.data.length) throw new PortalError("Attach the purchase order.");
  if (input.file.data.length > PO_MAX_BYTES) throw new PortalError("The file is over 10 MB.");
  if (input.file.type && !PO_TYPES.includes(input.file.type)) throw new PortalError("Send the PO as a PDF, a picture or a spreadsheet.");
  const [dupe] = await db
    .select({ number: salesOrders.number })
    .from(salesOrders)
    .where(and(eq(salesOrders.orgId, who.orgId), eq(salesOrders.customerId, who.customerId), eq(salesOrders.customerPo, po), notInArray(salesOrders.status, ["cancelled"])));
  if (dupe) throw new PortalError(`PO ${po} is already with us as order ${dupe.number}.`);
  const userId = await ownerOf(db, who.orgId);
  const actor = { orgId: who.orgId, userId };
  const stored = await storeFile(who.orgId, input.file.name, input.file.data, input.file.type || "application/octet-stream");
  const order = await createOrder(db, actor, {
    customerId: who.customerId,
    customerPo: po,
    orderDate: today(),
    requestedDate: input.neededBy || null,
    notes: input.note?.trim() || null,
    internalNotes: `Sent through the customer portal by ${who.email}. The PO is attached.`,
    lines: [],
    allowEmpty: true,
    source: "portal",
    externalRef: `po:${po}`,
  });
  await db.insert(attachments).values({
    orgId: who.orgId,
    entityType: "order",
    entityId: order.id,
    filename: input.file.name.slice(0, 200) || `PO-${po}`,
    mime: input.file.type || "application/octet-stream",
    size: stored.size,
    storageKey: stored.key,
    kind: "customer-po",
    note: `From ${who.email}`,
  });
  await audit(db, { ...actor, action: "portal.po", entityType: "order", entityId: order.id, data: { email: who.email, po } });
  return { ...order, stored };
}

/** For the office: a sign-in link to copy or send, valid a week, for one address at the customer. */
export async function officePortalLink(db: DbOrTx, actor: { orgId: string; userId: string }, customerId: string, email: string) {
  const addresses = await addressesOf(db, actor.orgId, customerId);
  const e = email.trim().toLowerCase();
  if (!addresses.includes(e)) throw new PortalError("That address is not on this customer or its contacts.");
  const link = await createPortalLink(db, { orgId: actor.orgId, customerId, email: e, createdBy: actor.userId, minutes: OFFICE_LINK_DAYS * 24 * 60 });
  await audit(db, { ...actor, action: "portal.link", entityType: "customer", entityId: customerId, data: { email: e } });
  return link;
}

export { addressesOf as portalAddresses };
