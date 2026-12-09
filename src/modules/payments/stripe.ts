import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customerPayments, customers, invoices, orgs } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { appUrl } from "@/lib/env";
import { round4, today } from "@/lib/money";
import { recordCustomerPayment } from "@/modules/shipping/service";
import { assertMayConnect, getIntegration, newHookKey, removeIntegration, saveIntegration } from "@/modules/integrations/service";

/**
 * Card and bank payments on invoices through the company's own Stripe
 * account: the owner pastes a key in Settings, Connections; Kitwise registers
 * a webhook on that account, a pay link goes on an open invoice, and the
 * payment records itself when the customer pays. The money goes to the
 * company. The site's own STRIPE_SECRET_KEY is Kitwise's billing and never
 * takes a company's payments. No SDK; the API is a few HTTP calls.
 */
type Actor = { orgId: string; userId: string };

export class PaymentsError extends Error {}

type StripeFetch = typeof fetch;

const base = () => (process.env.STRIPE_API_BASE ?? "https://api.stripe.com/v1").replace(/\/$/, "");

async function stripe<T>(key: string, path: string, params: Record<string, string>, fetchFn: StripeFetch, method: "GET" | "POST" | "DELETE" = "POST"): Promise<T> {
  const body = new URLSearchParams(params).toString();
  const res = await fetchFn(`${base()}/${path}${method === "POST" || !body ? "" : `?${body}`}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: method === "POST" ? body : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };
  if (!res.ok) throw new PaymentsError(data.error?.message ?? `Stripe answered ${res.status}`);
  return data;
}

type StripeConfig = { hookKey?: string; webhookId?: string | null; webhookNote?: string | null; keyEnd?: string; live?: boolean };

/** The company's own Stripe account, opened; null when it has not connected one. */
export async function companyStripe(db: DbOrTx, orgId: string) {
  const conn = await getIntegration<StripeConfig>(db, orgId, "stripe");
  const key = conn?.secrets?.apiKey;
  return conn && key ? { key, conn } : null;
}

export async function payLinksOn(db: DbOrTx, orgId: string): Promise<boolean> {
  return !!(await companyStripe(db, orgId));
}

/**
 * Connect the company's Stripe account. The key is checked by listing its
 * payment links; on a public https address a webhook is registered for
 * completed checkouts, and its signing secret is kept with the key.
 */
export async function connectStripe(db: DbOrTx, actor: Actor, apiKey: string, fetchFn: StripeFetch = fetch) {
  await assertMayConnect(db, actor.orgId);
  const key = apiKey.trim();
  if (!/^(sk|rk)_(live|test)_\w{8,}$/.test(key)) throw new PaymentsError("Paste a secret key from Stripe (Developers, API keys): it starts with sk_live_ or sk_test_, or rk_ for a restricted key.");
  try {
    await stripe(key, "payment_links", { limit: "1" }, fetchFn, "GET");
  } catch (e) {
    throw new PaymentsError(`Stripe did not take that key: ${e instanceof Error ? e.message : "no answer"}`);
  }
  const previous = await companyStripe(db, actor.orgId);
  if (previous?.conn.config.webhookId) await stripe(previous.key, `webhook_endpoints/${previous.conn.config.webhookId}`, {}, fetchFn, "DELETE").catch(() => null);
  const hookKey = newHookKey();
  const site = appUrl();
  let webhookId: string | null = null;
  let webhookSecret: string | undefined;
  let webhookNote: string | null = null;
  if (site.startsWith("https://")) {
    try {
      const hook = await stripe<{ id: string; secret: string }>(
        key,
        "webhook_endpoints",
        { url: `${site}/api/webhooks/stripe/${hookKey}`, "enabled_events[0]": "checkout.session.completed", description: "Kitwise: payments on invoice pay links" },
        fetchFn,
      );
      webhookId = hook.id;
      webhookSecret = hook.secret;
    } catch (e) {
      webhookNote = `Payments will not record themselves: ${e instanceof Error ? e.message : "Stripe refused the address"}. A restricted key needs write access to Webhook Endpoints.`;
    }
  } else webhookNote = "Payments record themselves only when the app is on a public https address; until then, record them by hand.";
  return saveIntegration(db, actor, "stripe", { hookKey, webhookId, webhookNote, keyEnd: key.slice(-4), live: key.includes("_live_") }, { apiKey: key, webhookSecret });
}

/** Disconnect: the open pay links are switched off first, so nobody pays into an account Kitwise no longer hears from. */
export async function disconnectStripe(db: DbOrTx, actor: Actor, fetchFn: StripeFetch = fetch) {
  const s = await companyStripe(db, actor.orgId);
  const open = await db
    .select({ id: invoices.id, payLinkId: invoices.payLinkId })
    .from(invoices)
    .where(and(eq(invoices.orgId, actor.orgId), isNotNull(invoices.payLinkUrl)));
  for (const inv of open) {
    if (s && inv.payLinkId) await stripe(s.key, `payment_links/${inv.payLinkId}`, { active: "false" }, fetchFn).catch(() => null);
    await db.update(invoices).set({ payLinkUrl: null, updatedAt: new Date() }).where(eq(invoices.id, inv.id));
  }
  if (s?.conn.config.webhookId) await stripe(s.key, `webhook_endpoints/${s.conn.config.webhookId}`, {}, fetchFn, "DELETE").catch(() => null);
  await removeIntegration(db, actor, "stripe");
  return { linksOff: open.length };
}

/**
 * A payment link for the invoice's open amount. One price per invoice (Stripe
 * needs one), then the link itself, which never expires; the invoice keeps
 * the URL so it prints and emails with it.
 */
export async function createPayLink(db: DbOrTx, actor: Actor, invoiceId: string, fetchFn: StripeFetch = fetch, siteUrl?: string) {
  const [inv] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, actor.orgId)));
  if (!inv) throw new PaymentsError("Invoice not found.");
  if (inv.status !== "issued") throw new PaymentsError("Only an issued, unpaid invoice can take a pay link.");
  const open = round4(Number(inv.total) - Number(inv.amountPaid));
  if (open <= 0) throw new PaymentsError("Nothing is open on this invoice.");
  const account = await companyStripe(db, actor.orgId);
  if (!account) throw new PaymentsError("Connect your Stripe account in Settings, Connections first.");
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const [cust] = await db.select({ name: customers.name }).from(customers).where(eq(customers.id, inv.customerId));
  const currency = (org?.settings.currency ?? "USD").toLowerCase();
  const price = await stripe<{ id: string }>(
    account.key,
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
  if (siteUrl) {
    params["after_completion[type]"] = "redirect";
    params["after_completion[redirect][url]"] = `${siteUrl}/paid?invoice=${inv.number}`;
  }
  const link = await stripe<{ id: string; url: string }>(account.key, "payment_links", params, fetchFn);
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
  const [inv] = await db.select({ id: invoices.id, orgId: invoices.orgId, payLinkId: invoices.payLinkId }).from(invoices).where(eq(invoices.id, invoiceId));
  if (!inv?.payLinkId) return;
  const account = await companyStripe(db, inv.orgId);
  try {
    if (account) await stripe(account.key, `payment_links/${inv.payLinkId}`, { active: "false" }, fetchFn);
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
export async function handleStripeEvent(db: DbOrTx, event: StripeEvent, fetchFn: StripeFetch = fetch, forOrg?: string): Promise<{ handled: boolean; paymentId?: string; note?: string }> {
  if (event.type !== "checkout.session.completed") return { handled: false, note: `ignored ${event.type}` };
  const s = event.data.object;
  if (s.payment_status && s.payment_status !== "paid") return { handled: false, note: `payment_status ${s.payment_status}` };
  const invoiceId = s.metadata?.invoiceId;
  const orgId = s.metadata?.orgId;
  if (!invoiceId || !orgId) return { handled: false, note: "no invoice in metadata" };
  // On a company's own webhook, only that company's invoices.
  if (forOrg && orgId !== forOrg) return { handled: false, note: "not this company's invoice" };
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
