import { beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { customerPayments, invoices, messages, orgs, projects, quotes, salesOrders, users, workOrders } from "@/lib/db/schema";
import { seedDemo } from "@/lib/db/seed";
import { modesOf } from "@/lib/modes";
import { orderMargin, orderMargins, projectMargin, workOrderMargin } from "@/modules/reports/margin";
import { trends } from "@/modules/reports/trends";
import { listViews, renderView, saveView, updateView, viewHref } from "@/modules/views/service";
import { applyProviderEvent, composeDocumentEmail, documentSummary, documentToken, parseDocumentToken, sendDocument, sendMessage } from "@/modules/messages/service";
import { statusForEvent, verifyResendSignature, type OutboundEmail } from "@/modules/messages/provider";
import { createPayLink, handleStripeEvent, verifyStripeSignature } from "@/modules/payments/stripe";
import { buildDigest, runScheduled } from "@/modules/digest/service";

/**
 * Did we make money: margins with the variance explained, saved views, mail
 * that leaves the app with its status, card payments that post themselves,
 * and the Monday digest. All on the sample companies.
 */
let db: Db;
let make = "";
let serve = "";
let userId = "";
const rows = <R>(res: unknown) => (res as { rows: R[] }).rows;
const outbox: OutboundEmail[] = [];
const fakeSender = async (m: OutboundEmail) => {
  outbox.push(m);
  return { id: `re_${outbox.length}` };
};

beforeAll(async () => {
  db = await createTestDb();
  await seedDemo(db);
  const byType = rows<{ id: string; t: string }>(await db.execute(sql`select id, settings->>'businessType' t from orgs`));
  make = byType.find((o) => o.t === "manufacturer")!.id;
  serve = byType.find((o) => o.t === "services")!.id;
  const [u] = await db.select({ id: users.id }).from(users).limit(1);
  userId = u.id;
}, 600_000);

describe("margins", () => {
  it("explains a finished work order's cost against its estimate in one line", async () => {
    const [wo] = await db
      .select()
      .from(workOrders)
      .where(and(eq(workOrders.orgId, make), eq(workOrders.status, "complete")))
      .orderBy(desc(workOrders.completedAt))
      .limit(1);
    const m = await workOrderMargin(db, make, wo.id);
    expect(m.price).toBeGreaterThan(0);
    expect(m.actual).not.toBeNull();
    expect(m.estimate.total).toBeGreaterThan(0);
    expect(m.unitActual).not.toBeNull();
    expect(m.explain).toMatch(/each against .* standard/);
    expect(m.marginPct).not.toBeNull();
    expect(Math.abs(m.margin - (m.price - m.actual!.total))).toBeLessThan(0.02);
  });

  it("works a shipped order out line by line, and says nothing has shipped on an open one", async () => {
    const [shipped] = await db
      .select()
      .from(salesOrders)
      .where(and(eq(salesOrders.orgId, make), eq(salesOrders.status, "invoiced")))
      .limit(1);
    const m = await orderMargin(db, make, shipped.id);
    expect(m.lines.length).toBeGreaterThan(0);
    expect(m.actual).not.toBeNull();
    expect(m.shippedPct).toBe(100);
    expect(m.explain).toMatch(/against .* estimated/);
    expect(m.marginPct).toBeGreaterThan(0);
    const [open] = await db
      .select()
      .from(salesOrders)
      .where(and(eq(salesOrders.orgId, make), eq(salesOrders.status, "confirmed")))
      .limit(1);
    const o = await orderMargin(db, make, open.id);
    expect(o.actual).toBeNull();
    expect(o.explain).toMatch(/^Nothing shipped yet/);
    expect(o.cost).toBe(o.estimate.total);
  });

  it("reports margin by order over a period", async () => {
    const list = await orderMargins(db, make, "2000-01-01", "2100-01-01", 20);
    expect(list.length).toBeGreaterThan(5);
    expect(list.every((r) => r.price > 0)).toBe(true);
    expect(list.some((r) => r.actual !== null)).toBe(true);
  });

  it("sets a project's logged hours and expenses against its budget", async () => {
    const [p] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.orgId, serve), eq(projects.billing, "fixed")))
      .limit(1);
    const m = await projectMargin(db, serve, p.id);
    expect(m.price).toBe(Number(p.budgetAmount));
    expect(m.hours).toBeGreaterThan(0);
    expect(m.explain).toMatch(/h against .* budgeted|h logged/);
  });
});

describe("trends", () => {
  it("draws eight weeks of each trend that fits the business", async () => {
    const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, make));
    const t = await trends(db, make, modesOf(org.settings), new Date().toISOString().slice(0, 10));
    expect(t.map((x) => x.key)).toEqual(["otd", "wip", "accuracy", "winrate"]);
    for (const x of t) expect(x.points).toHaveLength(8);
    expect(t.find((x) => x.key === "otd")!.latest).not.toBeNull();
    expect(t.find((x) => x.key === "winrate")!.latest).not.toBeNull();
    const [so] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, serve));
    const ts = await trends(db, serve, modesOf(so.settings), new Date().toISOString().slice(0, 10));
    expect(ts.map((x) => x.key)).toEqual(["unbilled", "winrate"]);
    expect(ts[0].latest).toBeGreaterThan(0);
  });
});

describe("saved views", () => {
  it("saves a list's filters, renders it with totals, pins it and schedules it", async () => {
    const v = await saveView(db, { orgId: make, userId }, { name: "Open orders", kind: "orders", params: { status: "confirmed" } });
    expect(viewHref(v)).toBe("/orders?status=confirmed");
    const r = await renderView(db, make, v, 5);
    expect(r).not.toBeNull();
    expect(r!.count).toBeGreaterThan(0);
    expect(r!.rows.length).toBeLessThanOrEqual(5);
    const valueCol = r!.columns.indexOf("Value");
    expect(r!.totals[valueCol]).toBeGreaterThan(0);
    await updateView(db, { orgId: make, userId }, v.id, { pinned: true, schedule: "weekly", emailTo: "owner@example.test" });
    const all = await listViews(db, make, "orders");
    expect(all.find((x) => x.id === v.id)?.pinned).toBe(true);
    // Saving the same name again updates the filters instead of making a second view.
    const again = await saveView(db, { orgId: make, userId }, { name: "Open orders", kind: "orders", params: { status: "shipped" } });
    expect(again.id).toBe(v.id);
    expect((await listViews(db, make, "orders")).filter((x) => x.name === "Open orders")).toHaveLength(1);
  });
});

describe("email", () => {
  it("composes a quote email with its lines, total and a signed link, sends it and marks the quote sent", async () => {
    const [q] = await db
      .select()
      .from(quotes)
      .where(and(eq(quotes.orgId, make), eq(quotes.status, "sent")))
      .limit(1);
    await db.update(quotes).set({ status: "draft" }).where(eq(quotes.id, q.id));
    const doc = await documentSummary(db, make, "quote", q.id);
    expect(doc?.lines.length).toBeGreaterThan(0);
    const draft = composeDocumentEmail(doc!, "Northline", "https://example.test/d/x");
    expect(draft.html).toContain("https://example.test/d/x");
    expect(draft.subject).toContain(q.number);
    const res = await sendDocument(db, { orgId: make, userId }, "quote", q.id, { to: "buyer@example.test" }, fakeSender);
    expect(res.status).toBe("sent");
    expect(outbox[outbox.length - 1].to).toEqual(["buyer@example.test"]);
    expect(outbox[outbox.length - 1].html).toContain("Total");
    const [after] = await db.select().from(quotes).where(eq(quotes.id, q.id));
    expect(after.status).toBe("sent");
    const t = documentToken(make, "quote", q.id);
    expect(parseDocumentToken(t)).toEqual({ orgId: make, kind: "quote", id: q.id });
    expect(parseDocumentToken(`${t}x`)).toBeNull();
  });

  it("keeps a message as unsent when no provider is set, and follows the provider's events", async () => {
    const kept = await sendMessage(db, { orgId: make, userId }, { kind: "other", to: "a@b.test", subject: "Hello", html: "<p>Hi</p>" }, null);
    expect(kept.status).toBe("unsent");
    const sent = await sendMessage(db, { orgId: make, userId }, { kind: "other", to: "a@b.test", subject: "Hello", html: "<p>Hi</p>" }, fakeSender);
    expect(sent.providerId).toBeTruthy();
    expect(await applyProviderEvent(db, sent.providerId!, "delivered")).toBe(true);
    await applyProviderEvent(db, sent.providerId!, "opened");
    await applyProviderEvent(db, sent.providerId!, "delivered"); // late duplicate never goes back
    const [m] = await db.select().from(messages).where(eq(messages.id, sent.id));
    expect(m.status).toBe("opened");
    expect(m.deliveredAt).not.toBeNull();
    expect(m.openedAt).not.toBeNull();
    expect(statusForEvent("email.bounced")).toBe("bounced");
    await expect(sendMessage(db, { orgId: make, userId }, { kind: "other", to: "not an address", subject: "x", html: "x" }, fakeSender)).rejects.toThrow(/not an email address/);
  });

  it("checks the provider's webhook signature the Svix way", () => {
    const secret = `whsec_${Buffer.from("topsecretkey").toString("base64")}`;
    const body = '{"type":"email.delivered"}';
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac("sha256", Buffer.from("topsecretkey")).update(`msg_1.${ts}.${body}`).digest("base64");
    expect(verifyResendSignature({ id: "msg_1", timestamp: ts, signature: `v1,${sig}` }, body, secret)).toBe(true);
    expect(verifyResendSignature({ id: "msg_1", timestamp: ts, signature: `v1,${sig}` }, body + " ", secret)).toBe(false);
  });
});

describe("card payments", () => {
  it("puts a pay link on an invoice and records the payment when the webhook arrives, once", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    const calls: string[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(String(url));
      const body = String(init?.body ?? "");
      if (String(url).endsWith("/prices")) return new Response(JSON.stringify({ id: "price_1" }), { status: 200 });
      if (String(url).endsWith("/payment_links")) return new Response(JSON.stringify({ id: "plink_1", url: "https://buy.stripe.com/test_1", body }), { status: 200 });
      return new Response(JSON.stringify({ id: "plink_1", active: false }), { status: 200 });
    }) as typeof fetch;
    const [inv] = await db
      .select()
      .from(invoices)
      .where(and(eq(invoices.orgId, make), eq(invoices.status, "issued")))
      .orderBy(desc(invoices.total))
      .limit(1);
    const open = Number(inv.total) - Number(inv.amountPaid);
    const link = await createPayLink(db, { orgId: make, userId }, inv.id, fakeFetch, "https://example.test");
    expect(link.url).toBe("https://buy.stripe.com/test_1");
    expect(link.amount).toBeCloseTo(open, 2);
    const [withLink] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(withLink.payLinkUrl).toBe("https://buy.stripe.com/test_1");
    const event = {
      id: "evt_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_1",
          payment_status: "paid",
          amount_total: Math.round(open * 100),
          currency: "usd",
          payment_intent: "pi_1",
          payment_link: "plink_1",
          metadata: { invoiceId: inv.id, orgId: make },
        },
      },
    };
    const r1 = await handleStripeEvent(db, event, fakeFetch);
    expect(r1.handled).toBe(true);
    const [paid] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(paid.status).toBe("paid");
    expect(paid.payLinkUrl).toBeNull();
    const [pay] = await db.select().from(customerPayments).where(eq(customerPayments.id, r1.paymentId!));
    expect(pay.method).toBe("card");
    expect(pay.reference).toBe("pi_1");
    const r2 = await handleStripeEvent(db, event, fakeFetch);
    expect(r2.note).toBe("already recorded");
    expect(calls.some((c) => c.includes("payment_links/plink_1"))).toBe(true);
    delete process.env.STRIPE_SECRET_KEY;
  });

  it("checks Stripe's signature header", () => {
    const secret = "whsec_test";
    const body = '{"id":"evt_1"}';
    const t = String(Math.floor(Date.now() / 1000));
    const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    expect(verifyStripeSignature(`t=${t},v1=${v1}`, body, secret)).toBe(true);
    expect(verifyStripeSignature(`t=${t},v1=${v1}`, body + "x", secret)).toBe(false);
    expect(verifyStripeSignature(`t=1,v1=${v1}`, body, secret)).toBe(false);
  });
});

describe("digest", () => {
  it("builds the Monday digest from Today's numbers and sends it, with scheduled views, on a Monday", async () => {
    const d = await buildDigest(db, make);
    expect(d.sections.map((s) => s.title)).toEqual(expect.arrayContaining(["Cash and receivables", "Last seven days", "Quotes", "Trends, this week"]));
    expect(d.html).toContain("Open orders");
    const [org] = await db.select().from(orgs).where(eq(orgs.id, make));
    await db
      .update(orgs)
      .set({ settings: { ...org.settings, digest: { to: "owner@example.test" } } })
      .where(eq(orgs.id, make));
    const before = outbox.length;
    const res = await runScheduled(db, "2026-12-07", fakeSender); // a Monday
    expect(res.failed).toEqual([]);
    expect(res.sent).toEqual(expect.arrayContaining([`digest ${make}`, "view Open orders"]));
    expect(outbox.length).toBe(before + 2);
    expect(outbox[outbox.length - 1].subject).toContain("Open orders");
    const quiet = await runScheduled(db, "2026-12-08", fakeSender); // a Tuesday: weekly things wait
    expect(quiet.sent).toEqual([]);
  });
});
