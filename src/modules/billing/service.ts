import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { billing, memberships, orgs, users } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { appUrl } from "@/lib/env";
import { EDITION_INFO, editionPrice, isEdition, PLAN, type Edition } from "@/lib/editions";
import { DEFAULT_MODES, type Modes } from "@/lib/modes";
import { addDays, fmtDate, today } from "@/lib/money";
import { fmtPrice, SUPPORT } from "@/lib/pricing";
import { resendSender, type Sender } from "@/modules/messages/provider";
import { accessFor, ensureBilling, goLiveDate, goLiveDeadline, type BillingRow } from "./access";
import { goLiveCoupon, periodEnd, priceFor, stripeCall, StripeError, type Fetch, type StripeSubscription } from "./stripe";

type Actor = { orgId: string; userId: string | null };

export class BillingError extends Error {}

export function paymentsConfigured(): boolean {
  return !!process.env.STRIPE_SECRET_KEY;
}

/**
 * Move a company to a version: the billing row and the settings mirror, and
 * any part the new version does not include is switched off (its data stays).
 */
export async function setEdition(db: DbOrTx, actor: Actor, orgId: string, edition: Edition, why = "billing.edition") {
  await ensureBilling(db, orgId);
  await db.update(billing).set({ edition, updatedAt: new Date() }).where(eq(billing.orgId, orgId));
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const was: Modes = { ...DEFAULT_MODES, ...(org?.settings.modes ?? {}) };
  const allowed = EDITION_INFO[edition].parts;
  const modes = Object.fromEntries((Object.keys(was) as (keyof Modes)[]).map((k) => [k, was[k] && allowed.includes(k)])) as Modes;
  if (!Object.values(modes).some(Boolean)) modes[allowed[0]] = true;
  await db
    .update(orgs)
    .set({ settings: { ...(org?.settings ?? {}), edition, modes }, updatedAt: new Date() })
    .where(eq(orgs.id, orgId));
  await audit(db, { orgId, userId: actor.userId, action: why, entityType: "org", entityId: orgId, data: { edition } });
}

async function ownerEmail(db: DbOrTx, actor: Actor) {
  if (!actor.userId) return null;
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, actor.userId));
  return u?.email ?? null;
}

/** Whether the go-live guarantee applies now: not running by 30 days after sign-up, and that day is at most two days off. */
export async function guaranteeDue(db: DbOrTx, orgId: string, row: BillingRow, now = new Date()): Promise<boolean> {
  if (row.guaranteeAt) return false;
  const [org] = await db.select({ createdAt: orgs.createdAt }).from(orgs).where(eq(orgs.id, orgId));
  if (!org) return false;
  const deadline = goLiveDeadline(org.createdAt);
  if (now.getTime() < deadline.getTime() - 2 * 86_400_000) return false;
  const live = row.goLiveAt ?? (await goLiveDate(db, orgId));
  return !live || live > deadline;
}

/**
 * Checkout for a version: a Stripe customer for the company, the version's
 * price, the rest of the trial carried over (Stripe charges when it ends), and
 * the go-live guarantee's coupon when it is due. Returns Stripe's page.
 */
export async function startCheckout(db: DbOrTx, actor: Actor, edition: Edition, fetchFn: Fetch = fetch): Promise<string> {
  if (!paymentsConfigured()) throw new BillingError("Payments are not set up on this site yet. Write to support and we will set up your company.");
  const access = await accessFor(db, actor.orgId);
  if (access.practiceOf) throw new BillingError("This is a practice copy; it follows the real company's version.");
  const row = await ensureBilling(db, actor.orgId);
  if (row.stripeSubscriptionId && row.status !== "canceled") throw new BillingError("The company already has a subscription: change its version instead.");
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const currency = (org?.settings.currency ?? "USD").toLowerCase();
  let customer = row.stripeCustomerId;
  if (!customer) {
    const c = await stripeCall<{ id: string }>("POST", "customers", { name: org?.name, email: (await ownerEmail(db, actor)) ?? undefined, metadata: { org: actor.orgId } }, fetchFn);
    customer = c.id;
    await db.update(billing).set({ stripeCustomerId: customer, updatedAt: new Date() }).where(eq(billing.orgId, actor.orgId));
  }
  const price = await priceFor(edition, EDITION_INFO[edition].label, editionPrice(edition), currency, fetchFn);
  // Stripe wants a trial to end at least two days out; a shorter rest of the trial is charged now.
  const trialEnd = row.status === "trialing" && row.trialEndsAt.getTime() > Date.now() + 2 * 86_400_000 ? Math.floor(row.trialEndsAt.getTime() / 1000) : undefined;
  const discounts = (await guaranteeDue(db, actor.orgId, row)) ? [{ coupon: await goLiveCoupon(fetchFn) }] : undefined;
  const back = `${appUrl()}/settings/billing`;
  const session = await stripeCall<{ id: string; url: string }>(
    "POST",
    "checkout/sessions",
    {
      mode: "subscription",
      customer,
      client_reference_id: actor.orgId,
      line_items: [{ price: price.id, quantity: 1 }],
      subscription_data: { trial_end: trialEnd, metadata: { org: actor.orgId, edition } },
      discounts,
      success_url: `${back}/return?checkout={CHECKOUT_SESSION_ID}`,
      cancel_url: back,
    },
    fetchFn,
  );
  if (discounts) await db.update(billing).set({ guaranteeAt: new Date() }).where(eq(billing.orgId, actor.orgId));
  await audit(db, { ...actor, action: "billing.checkout", entityType: "org", entityId: actor.orgId, data: { edition, guarantee: !!discounts } });
  return session.url;
}

const STATUS: Record<StripeSubscription["status"], BillingRow["status"]> = {
  trialing: "trialing",
  active: "active",
  past_due: "past_due",
  unpaid: "past_due",
  incomplete: "past_due",
  paused: "past_due",
  canceled: "canceled",
  incomplete_expired: "canceled",
};

/** Bring a company's billing in line with its Stripe subscription (from a webhook, a return from Checkout, or a change made here). */
export async function syncSubscription(db: DbOrTx, sub: StripeSubscription): Promise<string | null> {
  let [row] = sub.id ? await db.select().from(billing).where(eq(billing.stripeSubscriptionId, sub.id)) : [];
  if (!row && sub.metadata?.org) [row] = await db.select().from(billing).where(eq(billing.orgId, sub.metadata.org));
  if (!row) return null;
  const price = sub.items?.data?.[0]?.price;
  const edition = isEdition(sub.metadata?.edition) ? sub.metadata!.edition : isEdition(price?.metadata?.edition) ? price!.metadata!.edition : row.edition;
  const status = STATUS[sub.status] ?? row.status;
  await db
    .update(billing)
    .set({
      status,
      stripeSubscriptionId: sub.id,
      stripeCustomerId: typeof sub.customer === "string" ? sub.customer : row.stripeCustomerId,
      currentPeriodEnd: periodEnd(sub),
      cancelAtPeriodEnd: !!sub.cancel_at_period_end,
      pastDueSince: status === "past_due" ? (row.pastDueSince ?? new Date()) : null,
      priceMonthly: price?.unit_amount != null ? price.unit_amount / 100 : row.priceMonthly,
      updatedAt: new Date(),
    })
    .where(eq(billing.id, row.id));
  if (edition !== row.edition) await setEdition(db, { orgId: row.orgId, userId: null }, row.orgId, edition as Edition, "billing.edition.stripe");
  return row.orgId;
}

/** Back from Checkout: read the session and its subscription at once, so the page is right before Stripe's webhook arrives. */
export async function finishCheckout(db: DbOrTx, sessionId: string, orgId: string, fetchFn: Fetch = fetch) {
  const s = await stripeCall<{ client_reference_id?: string; subscription?: string | null }>("GET", `checkout/sessions/${encodeURIComponent(sessionId)}`, {}, fetchFn);
  if (s.client_reference_id !== orgId || !s.subscription) return null;
  const sub = await stripeCall<StripeSubscription>("GET", `subscriptions/${encodeURIComponent(s.subscription)}`, {}, fetchFn);
  return syncSubscription(db, { ...sub, metadata: { ...(sub.metadata ?? {}), org: orgId } });
}

/**
 * Change version. In the trial with no card it is a switch; with a
 * subscription the price changes now and Stripe settles the difference on the
 * next invoice. A company paid outside Kitwise asks the operator.
 */
export async function changeEdition(db: DbOrTx, actor: Actor, edition: Edition, fetchFn: Fetch = fetch) {
  const row = await ensureBilling(db, actor.orgId);
  if (row.edition === edition) return { changed: false };
  if (row.status === "manual") throw new BillingError("Your company is billed by invoice: write to support to change its version.");
  if (row.stripeSubscriptionId && row.status !== "canceled") {
    const sub = await stripeCall<StripeSubscription>("GET", `subscriptions/${encodeURIComponent(row.stripeSubscriptionId)}`, {}, fetchFn);
    const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
    const price = await priceFor(edition, EDITION_INFO[edition].label, editionPrice(edition), (org?.settings.currency ?? "USD").toLowerCase(), fetchFn);
    const updated = await stripeCall<StripeSubscription>(
      "POST",
      `subscriptions/${encodeURIComponent(sub.id)}`,
      { items: [{ id: sub.items.data[0].id, price: price.id }], proration_behavior: "create_prorations", metadata: { org: actor.orgId, edition } },
      fetchFn,
    );
    await syncSubscription(db, updated);
  }
  await setEdition(db, actor, actor.orgId, edition);
  return { changed: true };
}

export async function setCancelAtPeriodEnd(db: DbOrTx, actor: Actor, cancel: boolean, fetchFn: Fetch = fetch) {
  const row = await ensureBilling(db, actor.orgId);
  if (!row.stripeSubscriptionId) throw new BillingError("There is no subscription to change.");
  const sub = await stripeCall<StripeSubscription>("POST", `subscriptions/${encodeURIComponent(row.stripeSubscriptionId)}`, { cancel_at_period_end: cancel }, fetchFn);
  await syncSubscription(db, sub);
  await audit(db, { ...actor, action: cancel ? "billing.cancel" : "billing.resume", entityType: "org", entityId: actor.orgId });
}

/** Stripe's own page for the card on file and past invoices. */
export async function portalUrl(db: DbOrTx, actor: Actor, fetchFn: Fetch = fetch): Promise<string> {
  const row = await ensureBilling(db, actor.orgId);
  if (!row.stripeCustomerId) throw new BillingError("No card on file yet.");
  try {
    const s = await stripeCall<{ url: string }>("POST", "billing_portal/sessions", { customer: row.stripeCustomerId, return_url: `${appUrl()}/settings/billing` }, fetchFn);
    return s.url;
  } catch (e) {
    if (e instanceof StripeError && /configuration/i.test(e.message)) throw new BillingError("The card page is not switched on in Stripe yet (Stripe: Settings → Billing → Customer portal → Save).");
    throw e;
  }
}

/** Events Stripe sends about subscriptions; the rest go to the invoice pay links. */
export function isBillingEvent(event: { type: string; data?: { object?: { mode?: string } } }) {
  return event.type.startsWith("customer.subscription.") || event.type === "invoice.paid" || event.type === "invoice.payment_failed" || (event.type === "checkout.session.completed" && event.data?.object?.mode === "subscription");
}

export async function handleBillingEvent(db: DbOrTx, event: { type: string; data: { object: Record<string, unknown> } }, fetchFn: Fetch = fetch) {
  const o = event.data.object;
  if (event.type.startsWith("customer.subscription.")) return { handled: true, org: await syncSubscription(db, o as unknown as StripeSubscription) };
  const subId = (event.type === "checkout.session.completed" ? o.subscription : (o.subscription ?? (o as { parent?: { subscription_details?: { subscription?: string } } }).parent?.subscription_details?.subscription)) as string | undefined;
  if (!subId) return { handled: false };
  const sub = await stripeCall<StripeSubscription>("GET", `subscriptions/${encodeURIComponent(subId)}`, {}, fetchFn);
  if (event.type === "checkout.session.completed" && typeof o.client_reference_id === "string") sub.metadata = { ...(sub.metadata ?? {}), org: o.client_reference_id };
  return { handled: true, org: await syncSubscription(db, sub) };
}

/** The owners' addresses and the company's name, for the mail about its trial. */
async function owners(db: DbOrTx, orgId: string) {
  const people = await db
    .select({ email: users.email, name: users.name, company: orgs.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.role, "owner")));
  return { to: people.map((p) => p.email), company: people[0]?.company ?? "Your company", name: people.length === 1 ? people[0].name.split(" ")[0] : null };
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One plain email to a company's owners about its trial; false when there is nobody to send it to or no way to send. */
async function mailOwners(db: DbOrTx, orgId: string, sender: Sender | null, subject: (company: string) => string, lines: (company: string) => string[]): Promise<boolean> {
  if (!sender) return false;
  const o = await owners(db, orgId);
  if (!o.to.length) return false;
  const link = `${appUrl()}/settings/billing`;
  const body = [`Hello${o.name ? ` ${o.name}` : ""},`, ...lines(o.company), `Settings, Billing: ${link}`, `Questions: reply to this email.`];
  await sender({
    from: `Kitwise <${process.env.EMAIL_FROM || "onboarding@resend.dev"}>`,
    to: o.to,
    replyTo: SUPPORT.email,
    subject: subject(o.company),
    html: `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23;max-width:560px">${body
      .map((l) => (l.startsWith("Settings, Billing: ") ? `<p style="margin:16px 0"><a href="${link}" style="background:#0f7b6c;color:#fff;padding:10px 16px;border-radius:4px;text-decoration:none">Open Billing</a></p>` : `<p>${esc(l)}</p>`))
      .join("")}</div>`,
    text: body.join("\n\n"),
  });
  return true;
}

/**
 * The morning job: note when each company went live; give the go-live
 * guarantee to a paying company that is not running by its 30th day, before
 * its first charge; and tell the owners of a trial with no card, once, three
 * days before it ends, and once when the company goes read-only.
 */
export async function billingHousekeeping(db: DbOrTx, fetchFn: Fetch = fetch, now = new Date(), sender: Sender | null = resendSender()) {
  const rows = await db.select().from(billing);
  let live = 0;
  let guaranteed = 0;
  let mailed = 0;
  for (const row of rows) {
    if (row.status === "trialing" && !row.stripeSubscriptionId && !row.compUntil) {
      const left = Math.ceil((row.trialEndsAt.getTime() - now.getTime()) / 86_400_000);
      const ends = fmtDate(row.trialEndsAt.toISOString().slice(0, 10));
      const version = `${row.edition === PLAN ? "plan" : `${EDITION_INFO[row.edition].label} version`} at ${fmtPrice(editionPrice(row.edition))} a month`;
      try {
        if (left > 0 && left <= 3 && !row.trialMailAt) {
          const sent = await mailOwners(
            db,
            row.orgId,
            sender,
            () => `Your Kitwise trial ends on ${ends}`,
            (company) => [`The Kitwise trial for ${company} ends on ${ends}. To keep working after that, add a card in Settings, Billing: the first charge is on ${ends}, for the ${version}.`, `If you do nothing, ${company} becomes read-only on ${ends}. Everything is kept, and you can still look at it and export it.`],
          );
          if (sent) {
            await db.update(billing).set({ trialMailAt: now }).where(eq(billing.id, row.id));
            mailed++;
          }
        } else if (left <= 0 && !row.lockedMailAt) {
          const sent = await mailOwners(
            db,
            row.orgId,
            sender,
            (company) => `${company} is read-only on Kitwise`,
            (company) => [`The Kitwise trial for ${company} ended on ${ends}, so the company is read-only. Everything is kept, and you can still look at it and export it.`, `To keep working, add a card in Settings, Billing; the company opens again at once.`],
          );
          if (sent) {
            await db.update(billing).set({ lockedMailAt: now }).where(eq(billing.id, row.id));
            mailed++;
          }
        }
      } catch {
        // Tried again tomorrow.
      }
    }
    if (!row.goLiveAt) {
      const at = await goLiveDate(db, row.orgId);
      if (at) {
        await db.update(billing).set({ goLiveAt: at }).where(eq(billing.id, row.id));
        row.goLiveAt = at;
        live++;
      }
    }
    if (row.stripeSubscriptionId && row.status !== "canceled" && paymentsConfigured() && (await guaranteeDue(db, row.orgId, row, now))) {
      try {
        await stripeCall("POST", `subscriptions/${encodeURIComponent(row.stripeSubscriptionId)}`, { discounts: [{ coupon: await goLiveCoupon(fetchFn) }] }, fetchFn);
        await db.update(billing).set({ guaranteeAt: now }).where(and(eq(billing.id, row.id), isNull(billing.guaranteeAt)));
        await audit(db, { orgId: row.orgId, userId: null, action: "billing.guarantee", entityType: "org", entityId: row.orgId });
        guaranteed++;
      } catch {
        // Tried again tomorrow.
      }
    }
  }
  return { live, guaranteed, mailed };
}

/**
 * The operator's controls for one company: its version, an arrangement paid
 * outside Kitwise, free months, a longer trial, the guarantee by hand.
 */
export async function operatorUpdate(
  db: DbOrTx,
  operatorUserId: string,
  orgId: string,
  input: { edition?: Edition; manual?: { until: string | null } | null; compUntil?: string | null; trialDays?: number; guarantee?: boolean; note?: string | null },
  fetchFn: Fetch = fetch,
) {
  const row = await ensureBilling(db, orgId);
  const actor = { orgId, userId: operatorUserId };
  if (input.edition && input.edition !== row.edition) {
    if (row.stripeSubscriptionId && row.status !== "canceled" && paymentsConfigured()) await changeEdition(db, actor, input.edition, fetchFn);
    else await setEdition(db, actor, orgId, input.edition, "operator.edition");
  }
  const patch: Partial<BillingRow> = { updatedAt: new Date() };
  if (input.manual !== undefined) {
    if (input.manual) Object.assign(patch, { status: "manual", manualUntil: input.manual.until });
    else Object.assign(patch, { status: row.stripeSubscriptionId ? row.status : "trialing", manualUntil: null });
  }
  if (input.compUntil !== undefined) patch.compUntil = input.compUntil;
  if (input.trialDays) Object.assign(patch, { trialEndsAt: new Date(Math.max(Date.now(), row.trialEndsAt.getTime()) + input.trialDays * 86_400_000), trialMailAt: null, lockedMailAt: null });
  if (input.note !== undefined) patch.note = input.note;
  if (input.guarantee && !row.guaranteeAt) {
    if (row.stripeSubscriptionId && paymentsConfigured()) await stripeCall("POST", `subscriptions/${encodeURIComponent(row.stripeSubscriptionId)}`, { discounts: [{ coupon: await goLiveCoupon(fetchFn) }] }, fetchFn);
    else patch.compUntil = addDays(today(), 91);
    patch.guaranteeAt = new Date();
  }
  await db.update(billing).set(patch).where(eq(billing.id, row.id));
  await audit(db, { orgId, userId: operatorUserId, action: "operator.billing", entityType: "org", entityId: orgId, data: { ...input } });
}

/** Everything the operator sees about the companies on this site: no records, only who they are and where they stand. */
export async function companiesForOperator(db: DbOrTx) {
  const list = await db.select({ id: orgs.id, name: orgs.name, createdAt: orgs.createdAt, settings: orgs.settings }).from(orgs);
  const people = await db.select({ orgId: memberships.orgId }).from(memberships);
  const out = [];
  for (const o of list) {
    if (o.settings.demoBuiltOn || o.settings.practiceOf) continue;
    const access = await accessFor(db, o.id, o.settings);
    out.push({ id: o.id, name: o.name, createdAt: o.createdAt, access, people: people.filter((p) => p.orgId === o.id).length });
  }
  return out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}
