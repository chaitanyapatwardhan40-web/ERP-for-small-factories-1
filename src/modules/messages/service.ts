import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, invoiceLines, invoices, messages, orgs, purchaseOrderLines, purchaseOrders, quoteLines, quotes, salesOrderLines, salesOrders, vendors, type MessageStatus } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { fmtDate, fmtMoney, fmtQty, round4, fmtUnitPrice } from "@/lib/money";
import { customerStatement } from "@/modules/shipping/service";
import { poTotal } from "@/modules/purchasing/service";
import { emailConfigured, resendSender, type Sender } from "./provider";
import { appUrl } from "@/lib/env";

export { appUrl };

export type DocKind = "quote" | "order" | "po" | "invoice" | "statement";
export const DOC_KINDS: DocKind[] = ["quote", "order", "po", "invoice", "statement"];

type Actor = { orgId: string; userId: string };

export type DocSummary = {
  kind: DocKind;
  id: string;
  number: string;
  title: string;
  partyName: string;
  partyEmail: string | null;
  date: string;
  dueDate?: string | null;
  total: number;
  open?: number;
  lines: {
    description: string;
    qty: number;
    unitPrice: number;
    amount: number;
  }[];
  notes?: string | null;
  payLinkUrl?: string | null;
  /** Where the document is in the app, for the sender. */
  href: string;
  /** The print page, for the public link. */
  printPath: string;
};

/** The document, in the few fields an email and a public page need. */
export async function documentSummary(db: DbOrTx, orgId: string, kind: DocKind, id: string): Promise<DocSummary | null> {
  if (kind === "quote") {
    const [row] = await db
      .select({ q: quotes, c: customers })
      .from(quotes)
      .innerJoin(customers, eq(customers.id, quotes.customerId))
      .where(and(eq(quotes.id, id), eq(quotes.orgId, orgId)));
    if (!row) return null;
    const lines = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, id)).orderBy(asc(quoteLines.lineNo));
    return {
      kind,
      id,
      number: row.q.number,
      title: "Quote",
      partyName: row.c.name,
      partyEmail: row.c.email,
      date: row.q.quoteDate,
      dueDate: row.q.validUntil,
      total: Number(row.q.subtotal),
      lines: lines.map((l) => ({
        description: l.description,
        qty: Number(l.qty),
        unitPrice: Number(l.unitPrice),
        amount: round4(Number(l.qty) * Number(l.unitPrice) * (1 - Number(l.discountPct) / 100)),
      })),
      notes: row.q.notes,
      href: `/quotes/${id}`,
      printPath: `/print/quote/${id}`,
    };
  }
  if (kind === "order") {
    const [row] = await db
      .select({ o: salesOrders, c: customers })
      .from(salesOrders)
      .innerJoin(customers, eq(customers.id, salesOrders.customerId))
      .where(and(eq(salesOrders.id, id), eq(salesOrders.orgId, orgId)));
    if (!row) return null;
    const lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, id)).orderBy(asc(salesOrderLines.lineNo));
    return {
      kind,
      id,
      number: row.o.number,
      title: "Order acknowledgement",
      partyName: row.c.name,
      partyEmail: row.c.email,
      date: row.o.orderDate,
      dueDate: row.o.promisedDate,
      total: Number(row.o.subtotal),
      lines: lines.map((l) => ({
        description: l.description,
        qty: Number(l.qty),
        unitPrice: Number(l.unitPrice),
        amount: round4(Number(l.qty) * Number(l.unitPrice) * (1 - Number(l.discountPct) / 100)),
      })),
      notes: row.o.notes,
      href: `/orders/${id}`,
      printPath: `/print/order/${id}`,
    };
  }
  if (kind === "po") {
    const [row] = await db
      .select({ p: purchaseOrders, v: vendors })
      .from(purchaseOrders)
      .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
      .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.orgId, orgId)));
    if (!row) return null;
    const lines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, id)).orderBy(asc(purchaseOrderLines.lineNo));
    return {
      kind,
      id,
      number: row.p.number,
      title: "Purchase order",
      partyName: row.v.name,
      partyEmail: row.v.email,
      date: row.p.orderDate,
      dueDate: row.p.expectedDate,
      total: poTotal({
        subtotal: Number(row.p.subtotal),
        freight: Number(row.p.freight),
        tax: Number(row.p.tax),
      }),
      lines: lines.map((l) => ({
        description: l.vendorPartNo ? `${l.description} (${l.vendorPartNo})` : l.description,
        qty: Number(l.qty),
        unitPrice: Number(l.unitCost),
        amount: round4(Number(l.qty) * Number(l.unitCost)),
      })),
      notes: row.p.notes,
      href: `/purchasing/${id}`,
      printPath: `/print/po/${id}`,
    };
  }
  if (kind === "invoice") {
    const [row] = await db
      .select({ i: invoices, c: customers })
      .from(invoices)
      .innerJoin(customers, eq(customers.id, invoices.customerId))
      .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)));
    if (!row) return null;
    const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id)).orderBy(asc(invoiceLines.lineNo));
    return {
      kind,
      id,
      number: row.i.number,
      title: row.i.kind === "credit_memo" ? "Credit memo" : "Invoice",
      partyName: row.c.name,
      partyEmail: row.c.email,
      date: row.i.issueDate,
      dueDate: row.i.dueDate,
      total: Number(row.i.total),
      open: round4(Number(row.i.total) - Number(row.i.amountPaid)),
      lines: lines.map((l) => ({
        description: l.description,
        qty: Number(l.qty),
        unitPrice: Number(l.unitPrice),
        amount: Number(l.amount),
      })),
      notes: row.i.notes,
      payLinkUrl: row.i.status === "issued" ? row.i.payLinkUrl : null,
      href: `/invoices/${id}`,
      printPath: `/print/invoice/${id}`,
    };
  }
  // A statement is addressed to the customer, not a document with lines of its own.
  const [c] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, id), eq(customers.orgId, orgId)));
  if (!c) return null;
  const st = await customerStatement(db, orgId, id);
  return {
    kind,
    id,
    number: `Statement ${c.code}`,
    title: "Statement",
    partyName: c.name,
    partyEmail: c.email,
    date: new Date().toISOString().slice(0, 10),
    total: st.balance,
    open: st.balance,
    lines: st.open.map((o) => ({
      description: `${o.number}, due ${fmtDate(o.dueDate)}`,
      qty: 1,
      unitPrice: o.open,
      amount: o.open,
    })),
    href: `/customers/${id}`,
    printPath: `/print/statement/${id}`,
  };
}

// ---------------------------------------------------------------------------
// Public links: a signed token that opens one document without signing in.
// ---------------------------------------------------------------------------

function linkKey() {
  return `kitwise-doc:${process.env.SESSION_SECRET ?? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? ""}`;
}

export function documentToken(orgId: string, kind: DocKind, id: string): string {
  const payload = Buffer.from(`${orgId}:${kind}:${id}`).toString("base64url");
  const sig = createHmac("sha256", linkKey()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function parseDocumentToken(token: string): { orgId: string; kind: DocKind; id: string } | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", linkKey()).update(payload).digest("base64url");
  const a = Buffer.from(sig),
    b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const [orgId, kind, id] = Buffer.from(payload, "base64url").toString("utf8").split(":");
  if (!orgId || !id || !DOC_KINDS.includes(kind as DocKind)) return null;
  return { orgId, kind: kind as DocKind, id };
}


export function documentLink(orgId: string, kind: DocKind, id: string): string {
  return `${appUrl()}/d/${documentToken(orgId, kind, id)}`;
}

/**
 * The paperwork that goes with a shipment has a link of the same kind: it
 * opens the certificate of conformance, and from there the certs and the
 * inspection reports behind that shipment and no others.
 */
export function paperworkToken(orgId: string, shipmentId: string): string {
  const payload = Buffer.from(`${orgId}:paperwork:${shipmentId}`).toString("base64url");
  const sig = createHmac("sha256", linkKey()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function parsePaperworkToken(token: string): { orgId: string; shipmentId: string } | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", linkKey()).update(payload).digest("base64url");
  const a = Buffer.from(sig),
    b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const [orgId, kind, id] = Buffer.from(payload, "base64url").toString("utf8").split(":");
  if (!orgId || !id || kind !== "paperwork") return null;
  return { orgId, shipmentId: id };
}

export function paperworkLink(orgId: string, shipmentId: string): string {
  return `${appUrl()}/d/${paperworkToken(orgId, shipmentId)}`;
}

// ---------------------------------------------------------------------------
// Composing
// ---------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export type Draft = {
  to: string;
  subject: string;
  intro: string;
  html: string;
  text: string;
};

/** The default email for a document: a short message, the lines, the total and the link. */
export function composeDocumentEmail(doc: DocSummary, company: string, link: string, intro?: string): Draft {
  const what = doc.kind === "statement" ? "your statement" : `${doc.title.toLowerCase()} ${doc.number}`;
  const subject = doc.kind === "statement" ? `Statement from ${company}` : `${doc.title} ${doc.number} from ${company}`;
  const opening =
    intro ??
    (doc.kind === "quote"
      ? `Please find ${what} attached below. It is valid until ${fmtDate(doc.dueDate ?? doc.date)}.`
      : doc.kind === "order"
        ? `Thank you for your order. Here is ${what}; we expect to ship by ${fmtDate(doc.dueDate ?? doc.date)}.`
        : doc.kind === "po"
          ? `Please confirm ${what}. We need it by ${fmtDate(doc.dueDate ?? doc.date)}.`
          : doc.kind === "invoice"
            ? `Here is ${what}. ${doc.open ? `${fmtMoney(doc.open)} is due by ${fmtDate(doc.dueDate ?? doc.date)}.` : "It is paid in full. Thank you."}`
            : `Here is ${what}. ${doc.open ? `${fmtMoney(doc.open)} is open.` : "Nothing is open. Thank you."}`);
  const rows = doc.lines
    .map(
      (l) =>
        `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${esc(l.description)}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${fmtQty(l.qty)}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${fmtUnitPrice(l.unitPrice)}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${fmtMoney(l.amount)}</td></tr>`,
    )
    .join("");
  const pay = doc.payLinkUrl
    ? `<p style="margin:16px 0"><a href="${esc(doc.payLinkUrl)}" style="background:#0f7b6c;color:#fff;padding:10px 16px;border-radius:4px;text-decoration:none">Pay ${fmtMoney(doc.open ?? doc.total)} by card</a></p>`
    : "";
  const html = `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23;max-width:640px">
<p>${esc(opening)}</p>
<table style="border-collapse:collapse;width:100%;margin:12px 0"><thead><tr><th style="text-align:left;padding:4px 8px;border-bottom:2px solid #1b1f23">Description</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #1b1f23">Qty</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #1b1f23">Unit</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #1b1f23">Amount</th></tr></thead>
<tbody>${rows}</tbody>
<tfoot><tr><td colspan="3" style="padding:6px 8px;text-align:right;font-weight:600">Total</td><td style="padding:6px 8px;text-align:right;font-weight:600">${fmtMoney(doc.total)}</td></tr></tfoot></table>
${pay}<p><a href="${esc(link)}">View or print ${esc(doc.kind === "statement" ? "the statement" : `${doc.title.toLowerCase()} ${doc.number}`)}</a></p>
${doc.notes ? `<p style="color:#555">${esc(doc.notes)}</p>` : ""}
<p>${esc(company)}</p></div>`;
  const text = `${opening}\n\n${doc.lines.map((l) => `${l.description}  ${fmtQty(l.qty)} x ${fmtUnitPrice(l.unitPrice)} = ${fmtMoney(l.amount)}`).join("\n")}\nTotal ${fmtMoney(doc.total)}\n${doc.payLinkUrl ? `Pay by card: ${doc.payLinkUrl}\n` : ""}View or print: ${link}\n\n${company}`;
  return { to: doc.partyEmail ?? "", subject, intro: opening, html, text };
}

// ---------------------------------------------------------------------------
// Sending and status
// ---------------------------------------------------------------------------

export type SendInput = {
  kind: string;
  entityType?: string;
  entityId?: string;
  to: string;
  cc?: string | null;
  subject: string;
  html: string;
  text?: string;
};

/** Who mail goes out as: the company's own address when set, otherwise the provider's onboarding sender. */
export async function senderFor(db: DbOrTx, orgId: string): Promise<{ from: string; replyTo?: string; company: string }> {
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const email = org?.settings.email;
  const fromEmail = email?.fromEmail || process.env.EMAIL_FROM || "onboarding@resend.dev";
  const fromName = email?.fromName || org?.name || "Kitwise";
  return {
    from: `${fromName.replace(/[<>"]/g, "")} <${fromEmail}>`,
    replyTo: email?.replyTo || org?.settings.company?.email || undefined,
    company: org?.name ?? "",
  };
}

/**
 * Record a message and send it. Without a provider key the message is kept
 * as "unsent" so the record shows what was meant to go, and nothing is lost.
 */
export async function sendMessage(db: DbOrTx, actor: Actor, input: SendInput, sender: Sender | null = resendSender()) {
  const to = input.to
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!to.length) throw new Error("Give an email address to send to.");
  for (const t of to) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) throw new Error(`"${t}" is not an email address.`);
  const cc = (input.cc ?? "")
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const { from, replyTo } = await senderFor(db, actor.orgId);
  const [msg] = await db
    .insert(messages)
    .values({
      orgId: actor.orgId,
      kind: input.kind,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      to: to.join(", "),
      cc: cc.join(", ") || null,
      subject: input.subject,
      body: input.html,
      status: sender ? "queued" : "unsent",
      sentBy: actor.userId,
    })
    .returning();
  if (!sender) {
    await db
      .update(messages)
      .set({
        error: "Email is not set up: add RESEND_API_KEY to send.",
        updatedAt: new Date(),
      })
      .where(eq(messages.id, msg.id));
    await audit(db, {
      ...actor,
      action: "message.unsent",
      entityType: input.entityType ?? "message",
      entityId: input.entityId ?? msg.id,
      data: { to: msg.to, subject: input.subject },
    });
    return { ...msg, status: "unsent" as MessageStatus, sent: false };
  }
  try {
    const { id } = await sender({
      from,
      to,
      cc: cc.length ? cc : undefined,
      replyTo,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });
    await db
      .update(messages)
      .set({
        status: "sent",
        providerId: id,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(messages.id, msg.id));
    await audit(db, {
      ...actor,
      action: "message.send",
      entityType: input.entityType ?? "message",
      entityId: input.entityId ?? msg.id,
      data: { to: msg.to, subject: input.subject, providerId: id },
    });
    return {
      ...msg,
      status: "sent" as MessageStatus,
      providerId: id,
      sent: true,
    };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.update(messages).set({ status: "failed", error, updatedAt: new Date() }).where(eq(messages.id, msg.id));
    throw new Error(`Could not send: ${error}`);
  }
}

/** Email a document to its customer or vendor (or any address), with the default wording unless given. */
export async function sendDocument(
  db: DbOrTx,
  actor: Actor,
  kind: DocKind,
  id: string,
  opts: {
    to?: string;
    cc?: string | null;
    subject?: string;
    intro?: string;
  } = {},
  sender: Sender | null = resendSender(),
) {
  const doc = await documentSummary(db, actor.orgId, kind, id);
  if (!doc) throw new Error("Document not found.");
  const { company } = await senderFor(db, actor.orgId);
  const draft = composeDocumentEmail(doc, company, documentLink(actor.orgId, kind, id), opts.intro);
  const to = opts.to ?? draft.to;
  if (!to) throw new Error(`${doc.partyName} has no email address. Add one, or type an address.`);
  const entityType = kind === "statement" ? "customer" : kind === "po" ? "po" : kind;
  const res = await sendMessage(
    db,
    actor,
    {
      kind,
      entityType,
      entityId: id,
      to,
      cc: opts.cc,
      subject: opts.subject ?? draft.subject,
      html: draft.html,
      text: draft.text,
    },
    sender,
  );
  if (kind === "quote" && res.sent) {
    const [q] = await db.select({ status: quotes.status }).from(quotes).where(eq(quotes.id, id));
    if (q?.status === "draft") await db.update(quotes).set({ status: "sent", updatedAt: new Date() }).where(eq(quotes.id, id));
  }
  if (kind === "po" && res.sent) {
    const [p] = await db.select({ status: purchaseOrders.status }).from(purchaseOrders).where(eq(purchaseOrders.id, id));
    if (p?.status === "draft") await db.update(purchaseOrders).set({ status: "sent", sentAt: new Date(), updatedAt: new Date() }).where(eq(purchaseOrders.id, id));
  }
  return res;
}

/** What has gone out about a record, newest first. */
export async function messagesFor(db: DbOrTx, orgId: string, entityType: string, entityId: string) {
  return db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.entityType, entityType), eq(messages.entityId, entityId)))
    .orderBy(desc(messages.createdAt))
    .limit(10);
}

/** One line for a record's page: "Sent to a@b.c 2 Dec, delivered, opened". */
export function describeMessage(m: typeof messages.$inferSelect): string {
  const when = fmtDate((m.sentAt ?? m.createdAt).toISOString().slice(0, 10));
  if (m.status === "unsent") return `Kept for ${m.to}, not sent: email is not set up.`;
  if (m.status === "failed") return `Failed to ${m.to}: ${m.error ?? "unknown error"}.`;
  const trail = [m.status === "queued" ? "queued" : "sent", m.deliveredAt ? "delivered" : null, m.openedAt ? "opened" : null, m.bouncedAt ? "bounced" : null].filter(Boolean).join(", ");
  return `${when} to ${m.to}: ${trail}.`;
}

/** The provider's word on a message: delivered, opened, bounced. Later states never go back. */
export async function applyProviderEvent(db: DbOrTx, providerId: string, status: "sent" | "delivered" | "opened" | "bounced" | "failed", at = new Date()) {
  const [m] = await db.select().from(messages).where(eq(messages.providerId, providerId)).limit(1);
  if (!m) return false;
  const rank: Record<string, number> = {
    unsent: 0,
    queued: 1,
    sent: 2,
    failed: 3,
    delivered: 4,
    opened: 5,
    bounced: 6,
  };
  const patch: Partial<typeof messages.$inferInsert> = { updatedAt: at };
  if (status === "delivered") patch.deliveredAt = m.deliveredAt ?? at;
  if (status === "opened") patch.openedAt = m.openedAt ?? at;
  if (status === "bounced") patch.bouncedAt = m.bouncedAt ?? at;
  if (status === "failed") patch.error = m.error ?? "The provider could not deliver it.";
  if ((rank[status] ?? 0) > (rank[m.status] ?? 0)) patch.status = status;
  await db.update(messages).set(patch).where(eq(messages.id, m.id));
  return true;
}

export { emailConfigured };
