import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customerPayments, customers, invoices, orgs } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { round4, today } from "@/lib/money";
import { recordCustomerPayment } from "@/modules/shipping/service";

/**
 * Card and bank payments on invoices through Stripe payment links: one key
 * in the environment, a link on the invoice, and a webhook that records the
 * payment when it arrives. No SDK; the API is three HTTP calls.
 */
type Actor = { orgId: string; userId: string };

export function stripeConfigured(): boolean {
  return !!process.env.STRIPE_SECRET_KEY;
}

type StripeFetch = typeof fetch;

async function stripe<T>(path: string, params: Record<string, string>, fetchFn: StripeFetch): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Card payments are not set up: add STRIPE_SECRET_KEY.");
  const res = await fetchFn(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(params).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(data.error?.message ?? `Stripe answered ${res.status}`);
  return data;
}

/**
 * A payment link for the invoice's open amount. One price per invoice (Stripe
 * needs one), then the link itself, which never expires; the invoice keeps
 * the URL so it prints and emails with it.
 */
export async function createPayLink(db: DbOrTx, actor: Actor, invoiceId: string, fetchFn: StripeFetch = fetch, appUrl?: string) {
  const [inv] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, actor.orgId)));
  if (!inv) throw new Error("Invoice not found.");
  if (inv.status !== "issued") throw new Error("Only an issued, unpaid invoice can take a pay link.");
  const open = round4(Number(inv.total) - Number(inv.amountPaid));
  if (open <= 0) throw new Error("Nothing is open on this invoice.");
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const [cust] = await db.select({ name: customers.name }).from(customers).where(eq(customers.id, inv.customerId));
  const currency = (org?.settings.currency ?? "USD").toLowerCase();
  const price = await stripe<{ id: string }>(
    "prices",
    {
      currency,
      unit_amount: String(Math.round(open * 100)),
      "product_data[name]": `${org?.name ?? "Invoice"} ${inv.number}`,
      "metadata[invoiceId]": inv.id,
      "metadata[orgId]": actor.orgId,
    },
    fetchFn,
  );
  const params: Record<string, string> = {
    "line_items[0][price]": price.id,
    "line_items[0][quantity]": "1",
    "metadata[invoiceId]": inv.id,
    "metadata[orgId]": actor.orgId,
    "metadata[number]": inv.number,
    "payment_intent_data[description]": `${inv.number}${cust ? ` ${cust.name}` : ""}`,
  };
  if (appUrl) {
    params["after_completion[type]"] = "redirect";
    params["after_completion[redirect][url]"] = `${appUrl}/paid?invoice=${inv.number}`;
  }
  const link = await stripe<{ id: string; url: string }>("payment_links", params, fetchFn);
  await db.update(invoices).set({ payLinkUrl: link.url, payLinkId: link.id, updatedAt: new Date() }).where(eq(invoices.id, inv.id));
  await audit(db, {
    ...actor,
    action: "invoice.paylink",
    entityType: "invoice",
    entityId: inv.id,
    data: { linkId: link.id, amount: open },
  });
  return { url: link.url, id: link.id, amount: open };
}

/** Switch a link off once the invoice is paid or void, so nobody pays twice. */
export async function deactivatePayLink(db: DbOrTx, invoiceId: string, fetchFn: StripeFetch = fetch) {
  const [inv] = await db.select({ id: invoices.id, payLinkId: invoices.payLinkId }).from(invoices).where(eq(invoices.id, invoiceId));
  if (!inv?.payLinkId || !stripeConfigured()) return;
  try {
    await stripe(`payment_links/${inv.payLinkId}`, { active: "false" }, fetchFn);
  } catch {
    // The link stays up; a second payment would land as unapplied credit, never lost.
  }
  await db.update(invoices).set({ payLinkUrl: null, updatedAt: new Date() }).where(eq(invoices.id, invoiceId));
}

/** Stripe signs webhooks as "t=<unix>,v1=<hmac sha256 of t.body>". */
export function verifyStripeSignature(header: string | null, body: string, secret = process.env.STRIPE_WEBHOOK_SECRET, toleranceSeconds = 300): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = parts.t;
  const sigs = header
    .split(",")
    .filter((p) => p.startsWith("v1="))
    .map((p) => p.slice(3));
  if (!t || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return sigs.some((s) => s.length === expected.length && timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

export type StripeEvent = {
  id: string;
  type: string;
  data: {
    object: {
      id: string;
      payment_status?: string;
      amount_total?: number;
      currency?: string;
      payment_intent?: string | null;
      payment_link?: string | null;
      metadata?: Record<string, string>;
    };
  };
};

/**
 * A completed checkout on a payment link becomes a customer payment on the
 * invoice, applied and posted like any other. Seen twice, it is recorded once.
 */
export async function handleStripeEvent(db: DbOrTx, event: StripeEvent, fetchFn: StripeFetch = fetch): Promise<{ handled: boolean; paymentId?: string; note?: string }> {
  if (event.type !== "checkout.session.completed") return { handled: false, note: `ignored ${event.type}` };
  const s = event.data.object;
  if (s.payment_status && s.payment_status !== "paid") return { handled: false, note: `payment_status ${s.payment_status}` };
  const invoiceId = s.metadata?.invoiceId;
  const orgId = s.metadata?.orgId;
  if (!invoiceId || !orgId) return { handled: false, note: "no invoice in metadata" };
  const [inv] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)));
  if (!inv) return { handled: false, note: "invoice not found" };
  const reference = s.payment_intent ?? s.id;
  const [dup] = await db
    .select({ id: customerPayments.id })
    .from(customerPayments)
    .where(and(eq(customerPayments.orgId, orgId), eq(customerPayments.reference, reference)));
  if (dup) return { handled: true, paymentId: dup.id, note: "already recorded" };
  const amount = round4((s.amount_total ?? 0) / 100);
  if (amount <= 0) return { handled: false, note: "no amount" };
  const open = round4(Number(inv.total) - Number(inv.amountPaid));
  const applied = Math.min(amount, open);
  // No person did this; the audit entry carries no user.
  const pay = await recordCustomerPayment(
    db,
    { orgId, userId: null as unknown as string },
    {
      customerId: inv.customerId,
      amount,
      paidAt: today(),
      method: "card",
      reference,
      memo: `Paid online${s.payment_link ? ` via ${s.payment_link}` : ""}`,
      applications: applied > 0 && inv.status === "issued" ? [{ invoiceId: inv.id, amount: applied }] : [],
    },
  );
  if (applied >= open - 1e-9) await deactivatePayLink(db, inv.id, fetchFn);
  return { handled: true, paymentId: pay.id };
}
