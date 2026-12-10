import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { billing, customers, inspectionPlans, orgs, sessions, users, workCenters } from "@/lib/db/schema";
import { createOrg, registerUser } from "@/modules/platform/service";
import { EDITION_INFO, PLAN, editionFor, editionForType, withinEdition } from "@/lib/editions";
import type { BusinessType } from "@/lib/modes";
import { modesOf } from "@/lib/modes";
import { fenced, fenceAvailable } from "@/lib/db/fence";
import { accessFor, stateOf, type BillingRow } from "@/modules/billing/access";
import { billingHousekeeping, changeEdition, handleBillingEvent, operatorUpdate, setCancelAtPeriodEnd, startCheckout } from "@/modules/billing/service";
import { GO_LIVE_COUPON, stripeForm } from "@/modules/billing/stripe";
import { passwordProblem } from "@/lib/auth/password-rules";
import { LIMITS, limitKey, overLimit, recordFailure } from "@/lib/auth/limits";
import { base32Decode, base32Encode, checkTotp, hashRecovery, stepAt, totpCode } from "@/lib/auth/totp";
import { beginTotp, confirmTotp, peekPasswordReset, pendingToken, readPendingToken, requestPasswordReset, resetPassword, verifySecondFactor } from "@/modules/platform/signin";
import { backupTables, dumpDatabase, openBackup, restoreInto, sealBackup } from "@/modules/ops/backup";
import { recordCheck, uptimeByDay } from "@/modules/ops/status";
import { verifyPassword } from "@/lib/auth/password";
import type { OutboundEmail } from "@/modules/messages/provider";
import { assertCan, Locked } from "@/lib/tenancy";
import { createApiKey } from "@/modules/api/keys";
import { handleApi } from "@/modules/api/router";
import { execute } from "@/modules/assistant/service";
import { runScheduled } from "@/modules/digest/service";

/**
 * Ready to sell: versions and the lock, Stripe subscriptions and the go-live
 * guarantee, sign-in guard rails, the database fence, backups and uptime.
 */
let db: Db;
const DAY = 86_400_000;

async function company(name: string, businessType: BusinessType = "wholesaler") {
  const user = await registerUser(db, { email: `${name.toLowerCase().replace(/\W+/g, "")}-${Math.random().toString(36).slice(2, 7)}@example.com`, name: `${name} Owner`, password: "a long enough phrase" });
  const org = await createOrg(db, { name, ownerUserId: user.id, businessType });
  return { org, user, actor: { orgId: org.id, userId: user.id } };
}

beforeAll(async () => {
  db = await createTestDb();
  process.env.STRIPE_SECRET_KEY = "sk_test_ready";
  process.env.KITWISE_SECRET_KEY = "ready-test-secret";
}, 120_000);

describe("versions and the lock", () => {
  it("starts a trial on the version that fits what the company does, and keeps its parts inside it", async () => {
    expect(editionForType("wholesaler")).toBe("trade");
    expect(editionForType("machining")).toBe("make");
    expect(editionForType("assembly")).toBe(PLAN);
    expect(editionFor({ make: false, stock: true, serve: true, sellOnline: false })).toBe("everything");
    const { org } = await company("Harbor Trading");
    const [row] = await db.select().from(billing).where(eq(billing.orgId, org.id));
    expect(row).toMatchObject({ edition: "trade", status: "trialing" });
    expect(row.trialEndsAt.getTime() - Date.now()).toBeGreaterThan(29 * DAY);
    const [o] = await db.select().from(orgs).where(eq(orgs.id, org.id));
    expect(o.settings.edition).toBe("trade");
    // Trade has no making: even switched on in the settings, the part stays off.
    expect(modesOf({ ...o.settings, modes: { ...o.settings.modes, make: true } }).make).toBe(false);
    expect(withinEdition({ make: true, stock: true, serve: true, sellOnline: true }, "services")).toEqual({ make: false, stock: false, serve: true, sellOnline: false });
    expect(EDITION_INFO.everything.parts).toHaveLength(4);
  });

  it("signs a shop up on the plan, with work centers and inspection plans for its kind of work", async () => {
    const { org } = await company("Ridge Machining", "machining");
    const [row] = await db.select().from(billing).where(eq(billing.orgId, org.id));
    expect(row).toMatchObject({ edition: PLAN, status: "trialing" });
    const centers = await db.select().from(workCenters).where(eq(workCenters.orgId, org.id));
    expect(centers.map((c) => c.code).sort()).toEqual(["DEBURR", "INSP", "LATHE", "MILL", "OUT", "SAW"]);
    expect(Number(centers.find((c) => c.code === "MILL")!.hourlyRate)).toBe(95);
    expect(Number(centers.find((c) => c.code === "OUT")!.hourlyRate)).toBe(0);
    const plans = await db.select().from(inspectionPlans).where(eq(inspectionPlans.orgId, org.id));
    expect(plans.map((p) => p.stage).sort()).toEqual(["final", "in_process"]);
    const [o] = await db.select().from(orgs).where(eq(orgs.id, org.id));
    expect(o.settings).toMatchObject({ businessType: "machining", shop: { workCenters: 6 }, modes: { make: true, stock: true, serve: false, sellOnline: false } });
    // An assembler starts with kitting, assembly, wire, test and pack.
    const asm = await company("Bay Builds", "assembly");
    const asmCenters = await db.select({ code: workCenters.code }).from(workCenters).where(eq(workCenters.orgId, asm.org.id));
    expect(asmCenters.map((c) => c.code)).toEqual(expect.arrayContaining(["KIT", "ASM", "WIRE", "TEST", "PACK"]));
  });

  it("is open in the trial, read-only after it, open again when paid, given free months or billed outside", () => {
    const now = new Date("2026-12-08T12:00:00Z");
    const row = { status: "trialing", trialEndsAt: new Date(now.getTime() + 3 * DAY), stripeSubscriptionId: null, compUntil: null, manualUntil: null, pastDueSince: null, currentPeriodEnd: null, cancelAtPeriodEnd: false } as unknown as BillingRow;
    expect(stateOf(row, now)).toMatchObject({ state: "trial", daysLeft: 3 });
    const ended = { ...row, trialEndsAt: new Date(now.getTime() - DAY) };
    expect(stateOf(ended, now).state).toBe("locked");
    expect(stateOf({ ...ended, stripeSubscriptionId: "sub_1" }, now).state).toBe("ok");
    expect(stateOf({ ...ended, compUntil: "2026-12-31" }, now).state).toBe("ok");
    expect(stateOf({ ...ended, status: "manual" }, now).state).toBe("ok");
    expect(stateOf({ ...ended, status: "manual", manualUntil: "2026-12-01" }, now).state).toBe("locked");
    expect(stateOf({ ...ended, status: "past_due", pastDueSince: new Date(now.getTime() - 3 * DAY) }, now)).toMatchObject({ state: "ok" });
    expect(stateOf({ ...ended, status: "past_due", pastDueSince: new Date(now.getTime() - 20 * DAY) }, now).state).toBe("locked");
    expect(stateOf({ ...ended, status: "canceled", currentPeriodEnd: new Date(now.getTime() + DAY) }, now).state).toBe("ok");
    expect(stateOf({ ...ended, status: "canceled", currentPeriodEnd: new Date(now.getTime() - DAY) }, now).state).toBe("locked");
  });

  it("gives a company from before versions a fresh trial on the smallest version that keeps what it uses", async () => {
    const { org } = await company("Old Mix", "other");
    await db.delete(billing).where(eq(billing.orgId, org.id));
    await db.update(orgs).set({ settings: sql`(${orgs.settings} - 'edition') || '{"modes":{"make":false,"stock":true,"serve":true,"retail":false,"sellOnline":false}}'::jsonb` }).where(eq(orgs.id, org.id));
    const a = await accessFor(db, org.id);
    expect(a).toMatchObject({ edition: "everything", state: "trial" });
    expect(a.daysLeft).toBeGreaterThanOrEqual(29);
  });

  it("keeps a company read-only once its trial ends: screens, the API and its keys", async () => {
    const { org, actor } = await company("Ended Co");
    const { key } = await createApiKey(db, actor, { name: "Shop", access: "write" });
    await db.update(billing).set({ trialEndsAt: new Date(Date.now() - DAY) }).where(eq(billing.orgId, org.id));
    const a = await accessFor(db, org.id);
    expect(a.state).toBe("locked");
    expect(() => assertCan({ role: "owner", locked: true, access: a }, "sales.edit")).toThrow(Locked);
    expect(() => assertCan({ role: "owner", locked: true, access: a }, "billing.manage")).not.toThrow();
    expect(() => assertCan({ role: "office", locked: false }, "billing.manage")).toThrow();
    const call = (method: string, body?: unknown) =>
      handleApi(new Request("http://localhost/api/v1/orders", { method, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), method, ["orders"], db);
    expect((await call("GET")).status).toBe(200);
    const refused = await call("POST", { lines: [] });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("read_only");
    // The assistant asks the same question as the screens.
    await expect(execute(db, { orgId: org.id, userId: actor.userId, role: "owner", locked: true, access: a } as never, "start_count", {})).rejects.toThrow(Locked);
    // And a read-only company gets no Monday digest.
    await db.update(orgs).set({ settings: sql`jsonb_set(${orgs.settings}, '{digest}', '{"to":"owner@ended.example"}')` }).where(eq(orgs.id, org.id));
    const mail: OutboundEmail[] = [];
    const r = await runScheduled(db, "2026-12-07", async (m) => {
      mail.push(m);
      return { id: "m" };
    });
    expect(r.sent).not.toContain(`digest ${org.id}`);
    expect(mail.some((m) => [m.to].flat().includes("owner@ended.example"))).toBe(false);
  });

  it("lets the operator set a version, bill by invoice, give free months and a longer trial", async () => {
    const { org, user } = await company("Invoice Co");
    await db.update(billing).set({ trialEndsAt: new Date(Date.now() - DAY) }).where(eq(billing.orgId, org.id));
    expect((await accessFor(db, org.id)).state).toBe("locked");
    await operatorUpdate(db, user.id, org.id, { manual: { until: null } });
    expect((await accessFor(db, org.id)).state).toBe("ok");
    await operatorUpdate(db, user.id, org.id, { edition: "make" });
    const [o] = await db.select().from(orgs).where(eq(orgs.id, org.id));
    expect(o.settings.edition).toBe("make");
    await operatorUpdate(db, user.id, org.id, { manual: null, trialDays: 10 });
    const a = await accessFor(db, org.id);
    expect(a.state).toBe("trial");
    expect(a.daysLeft).toBe(10);
  });
});

type Call = { method: string; path: string; form: URLSearchParams };

/** A stand-in for the parts of Stripe billing uses. */
function fakeStripe() {
  const calls: Call[] = [];
  const prices: Record<string, { id: string; unit_amount: number; currency: string; lookup_key: string; metadata: Record<string, string> }> = {};
  const subs: Record<string, { id: string; [k: string]: unknown }> = {};
  let coupon = false;
  // Stripe's ids are unique everywhere; so are the stand-in's, across tests.
  const tag = Math.random().toString(36).slice(2, 7);
  let n = 0;
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const form = new URLSearchParams(method === "GET" ? url.search : String(init?.body ?? ""));
    const path = url.pathname.replace(/^\/v1\//, "");
    calls.push({ method, path, form });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (path === "prices" && method === "GET") return json({ data: Object.values(prices).filter((p) => p.lookup_key === form.get("lookup_keys[0]")) });
    if (path === "prices") {
      const p = { id: `price_${tag}${++n}`, unit_amount: Number(form.get("unit_amount")), currency: form.get("currency")!, lookup_key: form.get("lookup_key")!, metadata: { edition: form.get("metadata[edition]")! } };
      prices[p.id] = p;
      return json(p);
    }
    if (path === "customers") return json({ id: `cus_${tag}${++n}` });
    if (path === "checkout/sessions") return json({ id: `cs_${tag}${++n}`, url: `https://checkout.stripe.test/cs_${tag}${n}` });
    if (path === `coupons/${GO_LIVE_COUPON}`) return coupon ? json({ id: GO_LIVE_COUPON }) : json({ error: { message: "No such coupon" } }, 404);
    if (path === "coupons") {
      coupon = true;
      return json({ id: GO_LIVE_COUPON });
    }
    const sub = path.match(/^subscriptions\/(sub_\w+)$/);
    if (sub) {
      const s = subs[sub[1]];
      if (method === "POST") {
        if (form.get("items[0][price]")) (s.items as { data: { id: string; price: unknown }[] }).data[0].price = prices[form.get("items[0][price]")!];
        if (form.get("cancel_at_period_end")) s.cancel_at_period_end = form.get("cancel_at_period_end") === "true";
        if (form.get("metadata[edition]")) s.metadata = { ...(s.metadata as object), edition: form.get("metadata[edition]") };
        if (form.get("discounts[0][coupon]")) s.discounts = [{ coupon: form.get("discounts[0][coupon]") }];
      }
      return json(s);
    }
    return json({ error: { message: `No route ${method} ${path}` } }, 404);
  }) as typeof fetch;
  const subscribe = (orgId: string, edition: string, priceId: string, status = "trialing") => {
    const id = `sub_${tag}${++n}`;
    subs[id] = { id, status, customer: "cus_1", cancel_at_period_end: false, metadata: { org: orgId, edition }, items: { data: [{ id: `si_${tag}${n}`, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400, price: prices[priceId] }] } };
    return subs[id];
  };
  return { fn, calls, prices, subs, subscribe };
}

describe("subscriptions through Stripe", () => {
  it("encodes nested Stripe parameters the way Stripe reads them", () => {
    expect(stripeForm({ line_items: [{ price: "p", quantity: 1 }], subscription_data: { metadata: { org: "o" } } }).toString()).toBe(
      "line_items%5B0%5D%5Bprice%5D=p&line_items%5B0%5D%5Bquantity%5D=1&subscription_data%5Bmetadata%5D%5Borg%5D=o",
    );
  });

  it("checks out a version with the trial carried over, follows the subscription, changes version and cancels", async () => {
    const s = fakeStripe();
    const { org, actor } = await company("Card Co");
    const url = await startCheckout(db, actor, "trade", s.fn);
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    const checkout = s.calls.find((c) => c.path === "checkout/sessions")!;
    expect(checkout.form.get("mode")).toBe("subscription");
    expect(Number(checkout.form.get("subscription_data[trial_end]"))).toBeGreaterThan(Date.now() / 1000 + 25 * 86400);
    expect(checkout.form.get("discounts[0][coupon]")).toBeNull();
    const priceId = checkout.form.get("line_items[0][price]")!;
    expect(s.prices[priceId]).toMatchObject({ unit_amount: 34900, lookup_key: "kitwise_trade_34900_usd_month" });
    // Stripe says the subscription exists: the company follows it.
    const sub = s.subscribe(org.id, "trade", priceId);
    await handleBillingEvent(db, { type: "customer.subscription.created", data: { object: sub } }, s.fn);
    let [row] = await db.select().from(billing).where(eq(billing.orgId, org.id));
    expect(row).toMatchObject({ status: "trialing", stripeSubscriptionId: sub.id, edition: "trade" });
    expect(Number(row.priceMonthly)).toBe(349);
    // A bigger version: the subscription's price changes and the company may switch on more.
    await changeEdition(db, actor, "everything", s.fn);
    const update = s.calls.findLast((c) => c.path === `subscriptions/${sub.id}` && c.method === "POST")!;
    expect(update.form.get("proration_behavior")).toBe("create_prorations");
    [row] = await db.select().from(billing).where(eq(billing.orgId, org.id));
    expect(row.edition).toBe("everything");
    // Back to Trade: making things goes off again, its data stays.
    await db.update(orgs).set({ settings: sql`jsonb_set(${orgs.settings}, '{modes,make}', 'true')` }).where(eq(orgs.id, org.id));
    await changeEdition(db, actor, "trade", s.fn);
    const [o] = await db.select().from(orgs).where(eq(orgs.id, org.id));
    expect(o.settings.modes?.make).toBe(false);
    await setCancelAtPeriodEnd(db, actor, true, s.fn);
    [row] = await db.select().from(billing).where(eq(billing.orgId, org.id));
    expect(row.cancelAtPeriodEnd).toBe(true);
    await handleBillingEvent(db, { type: "customer.subscription.deleted", data: { object: { ...s.subs[sub.id], status: "canceled", items: { data: [{ ...(s.subs[sub.id].items as { data: object[] }).data[0], current_period_end: Math.floor(Date.now() / 1000) - 60 }] } } } }, s.fn);
    expect((await accessFor(db, org.id)).state).toBe("locked");
  });

  it("gives three free months to a company not running by its 30th day, at checkout or before the first charge", async () => {
    const s = fakeStripe();
    const late = await company("Late Co");
    await db.update(orgs).set({ createdAt: new Date(Date.now() - 31 * DAY) }).where(eq(orgs.id, late.org.id));
    await startCheckout(db, late.actor, "trade", s.fn);
    expect(s.calls.find((c) => c.path === "checkout/sessions")!.form.get("discounts[0][coupon]")).toBe(GO_LIVE_COUPON);
    // A company that added a card early and is still not running when the trial ends gets it from the morning job.
    const early = await company("Early Card Co");
    await db.update(orgs).set({ createdAt: new Date(Date.now() - 29 * DAY) }).where(eq(orgs.id, early.org.id));
    const priceId = Object.keys(s.prices)[0];
    const sub = s.subscribe(early.org.id, "trade", priceId);
    await handleBillingEvent(db, { type: "customer.subscription.created", data: { object: sub } }, s.fn);
    const r = await billingHousekeeping(db, s.fn);
    expect(r.guaranteed).toBeGreaterThanOrEqual(1);
    expect(s.subs[sub.id].discounts).toEqual([{ coupon: GO_LIVE_COUPON }]);
    const [row] = await db.select().from(billing).where(eq(billing.orgId, early.org.id));
    expect(row.guaranteeAt).not.toBeNull();
  });
});

describe("telling owners about the trial", () => {
  it("emails the owners three days before the trial ends, and when the company goes read-only, once each", async () => {
    const soon = await company("Soon Co", "machining");
    await db.update(billing).set({ trialEndsAt: new Date(Date.now() + 2 * DAY + 3600_000) }).where(eq(billing.orgId, soon.org.id));
    const over = await company("Over Co");
    await db.update(billing).set({ trialEndsAt: new Date(Date.now() - DAY) }).where(eq(billing.orgId, over.org.id));
    const fresh = await company("Fresh Co");
    const mail: OutboundEmail[] = [];
    const sender = async (m: OutboundEmail) => {
      mail.push(m);
      return { id: `m${mail.length}` };
    };
    const to = (email: string) => mail.filter((m) => m.to.includes(email));
    const s = fakeStripe();
    await billingHousekeeping(db, s.fn, new Date(), sender);
    expect(to(soon.user.email).map((m) => m.subject)).toEqual([expect.stringMatching(/^Your Kitwise trial ends on /)]);
    expect(to(soon.user.email)[0].text).toMatch(/for the plan at \$349 a month/);
    expect(to(over.user.email).map((m) => m.subject)).toEqual(["Over Co is read-only on Kitwise"]);
    expect(to(fresh.user.email)).toHaveLength(0);
    await billingHousekeeping(db, s.fn, new Date(), sender);
    expect(to(soon.user.email).length + to(over.user.email).length).toBe(2);
    // A longer trial from the operator asks again when its end comes near.
    await operatorUpdate(db, over.user.id, over.org.id, { trialDays: 2 });
    await billingHousekeeping(db, s.fn, new Date(), sender);
    expect(to(over.user.email).map((m) => m.subject)).toEqual(["Over Co is read-only on Kitwise", expect.stringMatching(/^Your Kitwise trial ends on /)]);
  });
});

describe("sign-in guard rails", () => {
  it("asks for passwords that are long and not common", () => {
    expect(passwordProblem("short")).toMatch(/at least 10/);
    expect(passwordProblem("password123")).toMatch(/guessers/);
    expect(passwordProblem("aaaaaaaaaaaa")).toMatch(/repeated/);
    expect(passwordProblem("sam.owner-2026", { email: "sam.owner@example.com" })).toMatch(/email/);
    expect(passwordProblem("river-stone-2026", { email: "sam.owner@example.com", name: "Sam Owner" })).toBeNull();
    expect(passwordProblem("a long enough phrase")).toBeNull();
  });

  it("stops guessing after five wrong tries", async () => {
    const key = limitKey("login", `guess-${Math.random()}@example.com`);
    for (let i = 0; i < 4; i++) await recordFailure(db, key);
    expect(await overLimit(db, key, LIMITS.loginEmail)).toBe(false);
    await recordFailure(db, key);
    expect(await overLimit(db, key, LIMITS.loginEmail)).toBe(true);
  });

  it("makes the codes authenticator apps make (RFC 6238), each one once", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(secret).toString()).toBe("12345678901234567890");
    expect(totpCode(secret, 1)).toBe("287082");
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe("081804");
    const now = Date.now();
    const code = totpCode(secret, stepAt(now));
    const step = checkTotp(secret, code, null, now)!;
    expect(step).toBe(stepAt(now));
    expect(checkTotp(secret, code, step, now)).toBeNull();
    expect(checkTotp(secret, "000000", null, now === 0 ? 1 : now)).toBe(totpCode(secret, stepAt(now)) === "000000" ? stepAt(now) : null);
  });

  it("turns two-factor sign-in on with a first code, then signs in with a code or a recovery code once", async () => {
    const { user } = await company("Two Factor Co");
    const { secret } = await beginTotp(db, user.id);
    await expect(confirmTotp(db, user.id, "123", null)).rejects.toThrow(/not right/);
    const codes = await confirmTotp(db, user.id, totpCode(secret, stepAt() - 1), null);
    expect(codes).toHaveLength(10);
    const [u] = await db.select().from(users).where(eq(users.id, user.id));
    expect(u.totpEnabledAt).not.toBeNull();
    expect(u.recoveryHashes).toContain(hashRecovery(codes[0]));
    expect(await verifySecondFactor(db, user.id, totpCode(secret, stepAt()))).toBe("app");
    // The same code again is refused.
    await expect(verifySecondFactor(db, user.id, totpCode(secret, stepAt()))).rejects.toThrow(/not right/);
    expect(await verifySecondFactor(db, user.id, codes[0])).toBe("recovery");
    await expect(verifySecondFactor(db, user.id, codes[0])).rejects.toThrow(/not right/);
    const token = pendingToken(user.id, "/orders");
    expect(readPendingToken(token)).toEqual({ userId: user.id, next: "/orders" });
    expect(readPendingToken(token, Date.now() + 11 * 60_000)).toBeNull();
    expect(readPendingToken(`${token}x`)).toBeNull();
  });

  it("resets a password with a link that works once and signs the person out everywhere", async () => {
    const { user } = await company("Reset Co");
    const [u] = await db.select().from(users).where(eq(users.id, user.id));
    await db.insert(sessions).values({ tokenHash: `t-${Math.random()}`, userId: user.id, expiresAt: new Date(Date.now() + DAY) });
    const sent: OutboundEmail[] = [];
    const sender = async (m: OutboundEmail) => {
      sent.push(m);
      return { id: "m1" };
    };
    expect(await requestPasswordReset(db, "nobody@example.com", "1.2.3.4", sender)).toEqual({ sent: false, limited: false });
    expect(sent).toHaveLength(0);
    expect(await requestPasswordReset(db, u.email, "1.2.3.4", sender)).toEqual({ sent: true, limited: false });
    const token = (sent[0].text ?? "").match(/\/login\/reset\/([\w-]+)/)![1];
    expect((await peekPasswordReset(db, token))?.email).toBe(u.email);
    await expect(resetPassword(db, token, "short")).rejects.toThrow(/at least 10/);
    await resetPassword(db, token, "a brand new phrase");
    const [after] = await db.select().from(users).where(eq(users.id, user.id));
    expect(await verifyPassword("a brand new phrase", after.passwordHash)).toBe(true);
    expect(await db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
    await expect(resetPassword(db, token, "another long phrase")).rejects.toThrow(/used or has run out/);
  });
});

describe("the database fence", () => {
  it("fences every table that belongs to a company", async () => {
    const res = (await db.execute(sql`
      select c.table_name as t from information_schema.columns c
      where c.table_schema = 'public' and c.column_name = 'org_id'
        and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.table_name and p.policyname = 'kitwise_fence')`)) as unknown as { rows: { t: string }[] };
    expect(res.rows.map((r) => r.t)).toEqual([]);
    expect(await fenceAvailable(db)).toBe(true);
  });

  it("shows and takes only the company it runs for, whatever the query asks", async () => {
    const a = await company("Fence A");
    const b = await company("Fence B");
    await db.insert(customers).values([
      { orgId: a.org.id, code: "A-1", name: "Customer of A" },
      { orgId: b.org.id, code: "B-1", name: "Customer of B" },
    ]);
    const seen = await fenced(db, a.org.id, (tx) => tx.select({ name: customers.name, orgId: customers.orgId }).from(customers));
    expect(seen.map((c) => c.name)).toEqual(["Customer of A"]);
    const companies = await fenced(db, a.org.id, (tx) => tx.select({ id: orgs.id }).from(orgs));
    expect(companies.map((o) => o.id)).toEqual([a.org.id]);
    await expect(fenced(db, a.org.id, (tx) => tx.insert(customers).values({ orgId: b.org.id, code: "B-2", name: "Planted in B" }))).rejects.toThrow();
    await expect(fenced(db, a.org.id, (tx) => tx.select().from(users))).rejects.toThrow();
    // Outside the fence the application sees both, as before.
    expect((await db.select().from(customers)).length).toBeGreaterThanOrEqual(2);
  });
});

describe("backups and uptime", () => {
  it("backs up every table encrypted, refuses the wrong key, and restores into an empty database with every count matching", async () => {
    const key = Buffer.alloc(32, 7);
    const { payload, rows } = await dumpDatabase(db);
    expect(rows).toBeGreaterThan(10);
    expect(Object.keys(payload.tables)).not.toContain("sessions");
    const file = sealBackup(Buffer.from(JSON.stringify(payload)), key);
    expect(file.subarray(0, 4).toString()).toBe("KWB1");
    expect(file.toString("latin1")).not.toContain("Customer of A");
    expect(() => openBackup(file, Buffer.alloc(32, 8))).toThrow(/cannot be opened/);
    const fresh = await createTestDb();
    const r = await restoreInto(fresh, file, key);
    expect(r.rows).toBe(rows);
    for (const t of backupTables()) {
      const want = (payload.tables[t.name] ?? []).length;
      const got = ((await fresh.execute(sql`select count(*)::int as n from ${sql.identifier(t.name)}`)) as unknown as { rows: { n: number }[] }).rows[0].n;
      expect(`${t.name} ${got}`).toBe(`${t.name} ${want}`);
    }
    const [restored] = await fresh.select().from(billing).limit(1);
    expect(restored.trialEndsAt).toBeInstanceOf(Date);
    await expect(restoreInto(fresh, file, key)).rejects.toThrow(/empty database/);
  }, 60_000);

  it("counts uptime from the checks, one a minute, with gaps as down", async () => {
    const now = new Date("2026-12-08T12:00:00Z");
    const from = new Date(now.getTime() - 2 * 3600_000);
    for (let t = from.getTime(); t < now.getTime(); t += 5 * 60_000) {
      if (t >= from.getTime() + 3600_000 && t < from.getTime() + 3600_000 + 30 * 60_000) continue; // half an hour with no answer
      await recordCheck(db, "test", true, 5, new Date(t));
      await recordCheck(db, "test", true, 5, new Date(t + 10_000));
    }
    const up = await uptimeByDay(db, 1, now);
    expect(up.days[0].windows).toBeGreaterThan(10);
    expect(up.pct).toBeGreaterThan(70);
    expect(up.pct).toBeLessThan(80);
  });
});
