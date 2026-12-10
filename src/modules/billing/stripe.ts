import { createHmac } from "node:crypto";

/**
 * The Stripe calls billing needs, over plain HTTP like the invoice pay links:
 * prices found by lookup key (made on first use), customers, Checkout for a
 * subscription, changes to it, the customer portal and the go-live coupon.
 * STRIPE_API_BASE points the calls at a stand-in for tests.
 */
export type Fetch = typeof fetch;

export class StripeError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

const base = () => (process.env.STRIPE_API_BASE ?? "https://api.stripe.com/v1").replace(/\/$/, "");

/** Stripe's form encoding: nested objects and arrays as key[sub][0]=value. */
export function stripeForm(params: Record<string, unknown>, prefix = "", out = new URLSearchParams()): URLSearchParams {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => (typeof item === "object" && item !== null ? stripeForm(item as Record<string, unknown>, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item))));
    else if (typeof v === "object") stripeForm(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function stripeCall<T>(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, unknown> = {}, fetchFn: Fetch = fetch): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new StripeError("Payments are not set up on this site (STRIPE_SECRET_KEY).", 0);
  const form = stripeForm(params).toString();
  const url = `${base()}/${path}${method === "GET" && form ? `?${form}` : ""}`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded", "stripe-version": "2025-03-31.basil" },
      body: method === "GET" ? undefined : form,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new StripeError(`Stripe could not be reached (${e instanceof Error ? e.message : "network"}). Try again in a minute.`, 0);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new StripeError(data.error?.message ?? `Stripe answered ${res.status}`, res.status);
  return data;
}

export type StripePrice = { id: string; unit_amount: number | null; currency: string; lookup_key?: string | null; metadata?: Record<string, string> };
export type StripeSubscription = {
  id: string;
  status: "trialing" | "active" | "past_due" | "unpaid" | "canceled" | "incomplete" | "incomplete_expired" | "paused";
  customer: string;
  cancel_at_period_end: boolean;
  current_period_end?: number;
  trial_end?: number | null;
  metadata?: Record<string, string>;
  items: { data: { id: string; current_period_end?: number; price: StripePrice }[] };
  discounts?: unknown[];
};

/** The monthly price for a version at an amount: one lookup key per version, amount and currency, so a new amount makes a new price. */
export async function priceFor(edition: string, label: string, amount: number, currency = "usd", fetchFn: Fetch = fetch): Promise<StripePrice> {
  const cents = Math.round(amount * 100);
  const lookup = `kitwise_${edition}_${cents}_${currency}_month`;
  const found = await stripeCall<{ data: StripePrice[] }>("GET", "prices", { lookup_keys: [lookup], active: true, limit: 1 }, fetchFn);
  if (found.data[0]) return found.data[0];
  return stripeCall<StripePrice>(
    "POST",
    "prices",
    { unit_amount: cents, currency, recurring: { interval: "month" }, lookup_key: lookup, product_data: { name: label === "Kitwise" ? label : `Kitwise ${label}` }, metadata: { edition } },
    fetchFn,
  );
}

export const GO_LIVE_COUPON = "kitwise_golive_3m";

/** The go-live guarantee as a Stripe coupon: three months at no charge. Made once. */
export async function goLiveCoupon(fetchFn: Fetch = fetch): Promise<string> {
  try {
    await stripeCall("GET", `coupons/${GO_LIVE_COUPON}`, {}, fetchFn);
  } catch (e) {
    if (!(e instanceof StripeError) || e.status !== 404) throw e;
    await stripeCall("POST", "coupons", { id: GO_LIVE_COUPON, percent_off: 100, duration: "repeating", duration_in_months: 3, name: "Go-live guarantee: three months free" }, fetchFn);
  }
  return GO_LIVE_COUPON;
}

/** A subscription's paid-up-to time: on the subscription in older API versions, on its item in newer ones. */
export function periodEnd(sub: StripeSubscription): Date | null {
  const t = sub.items?.data?.[0]?.current_period_end ?? sub.current_period_end;
  return t ? new Date(t * 1000) : null;
}

/** Stripe-Signature for a stand-in or a test: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">. */
export function stripeSignature(body: string, secret: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}
