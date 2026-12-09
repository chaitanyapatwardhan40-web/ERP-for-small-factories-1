import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { seedDemo } from "@/lib/db/seed";
import { today } from "@/lib/money";
import { askNumbers, interpret } from "@/modules/assistant/service";
import { renderView } from "@/modules/views/service";
import { exportRows } from "./export";
import { summarize } from "./summary";
import { periodRange } from "./summary-spec";

/**
 * Checkpoint 8: a number question gives a table and a chart from the same
 * engine as saved views, with the working shown.
 */
let db: Db;
const org: Record<string, string> = {};
let userId = "";
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const one = async (q: ReturnType<typeof sql>) => Number(Object.values(rows<Record<string, unknown>>(await db.execute(q))[0])[0] ?? 0);

beforeAll(async () => {
  db = await createTestDb();
  await seedDemo(db);
  for (const o of rows<{ id: string; t: string }>(await db.execute(sql`select id, settings->>'businessType' t from orgs`))) org[o.t] = o.id;
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, "owner@kitwise.demo"));
  userId = u.id;
}, 600_000);

describe("number questions", () => {
  it("sums sales by customer the way the books do, biggest first, with the query shown", async () => {
    const s = await summarize(db, org.wholesaler, { measure: "sales", by: "customer", period: "last_12_months" });
    const { from, to } = periodRange("last_12_months", today());
    const expected = await one(sql`select coalesce(sum(case when kind = 'credit_memo' then -subtotal else subtotal end), 0) from invoices where org_id = ${org.wholesaler} and status in ('issued','paid') and issue_date between ${from} and ${to}`);
    expect(s.total).toBeCloseTo(expected, 2);
    expect(s.rows.length).toBeGreaterThan(3);
    expect(s.rows.length).toBeLessThanOrEqual(12);
    for (let i = 1; i < s.rows.length; i++) expect(s.rows[i - 1].value).toBeGreaterThanOrEqual(s.rows[i].value);
    expect(s.rows[0].href).toMatch(/^\/customers\//);
    expect(s.count).toBe(await one(sql`select count(*) from invoices where org_id = ${org.wholesaler} and status in ('issued','paid') and issue_date between ${from} and ${to}`));
    expect(s.how).toMatch(/^The line totals of invoices dated .+ before tax and freight\. Credit memos count against them/);
    expect(s.sql).toMatch(/from "invoices"/);
    expect(s.sql).toContain(`'${from}'`);
    expect(s.title).toMatch(/^Sales by customer, the last 12 months \(/);
  }, 60_000);

  it("puts every month in, empty ones too, and counts the café's till days as sales", async () => {
    const s = await summarize(db, org.wholesaler, { measure: "sales", by: "month", period: "last_12_months" });
    expect(s.rows).toHaveLength(12);
    expect(s.rows.map((r) => r.key)).toEqual([...s.rows.map((r) => r.key)].sort());
    const cafe = await summarize(db, org.cafe, { measure: "sales", by: "week", period: "last_30_days" });
    expect(cafe.how).toMatch(/days of counter sales entered from the till/);
    const till = await one(sql`select coalesce(sum(subtotal), 0) from daily_sales where org_id = ${org.cafe} and status = 'posted' and sale_date between ${cafe.from} and ${cafe.to}`);
    expect(till).toBeGreaterThan(0);
    expect(cafe.total).toBeGreaterThanOrEqual(till - 0.01);
    const byItem = await summarize(db, org.cafe, { measure: "sales", by: "item", period: "last_30_days" });
    expect(byItem.rows[0].href).toMatch(/^\/items\//);
  }, 60_000);

  it("answers purchases, payments, orders and hours", async () => {
    const p = await summarize(db, org.manufacturer, { measure: "purchases", by: "vendor", period: "last_12_months" });
    expect(p.rows[0].href).toMatch(/^\/vendors\//);
    expect(p.total).toBeCloseTo(await one(sql`select coalesce(sum(subtotal), 0) from vendor_bills where org_id = ${org.manufacturer} and status <> 'void' and bill_date between ${p.from} and ${p.to}`), 2);
    const pay = await summarize(db, org.wholesaler, { measure: "payments", by: "month", period: "this_year" });
    expect(pay.total).toBeCloseTo(await one(sql`select coalesce(sum(amount), 0) from customer_payments where org_id = ${org.wholesaler} and paid_at between ${pay.from} and ${pay.to}`), 2);
    const o = await summarize(db, org.manufacturer, { measure: "orders", by: "item", period: "last_12_months" });
    expect(o.rows.length).toBeGreaterThan(0);
    const h = await summarize(db, org.services, { measure: "hours", by: "project", period: "last_90_days" });
    expect(h.unit).toBe("h");
    expect(h.total).toBeCloseTo(await one(sql`select coalesce(sum(hours), 0) from time_entries where org_id = ${org.services} and work_date between ${h.from} and ${h.to}`), 2);
    const floor = await summarize(db, org.manufacturer, { measure: "hours", by: "person", period: "last_90_days" });
    expect(floor.sql).toContain("labor_entries");
  }, 60_000);

  it("is a saved view like any list: rows, a total, and the summary for its chart", async () => {
    const data = await exportRows(db, org.wholesaler, "summary", { measure: "purchases", by: "vendor", period: "this_year" });
    expect(data?.columns).toEqual(["Vendor", "Purchases"]);
    const r = await renderView(db, org.wholesaler, { kind: "summary", params: { measure: "purchases", by: "vendor", period: "this_year" } }, 8);
    expect(r?.summary?.spec).toEqual({ measure: "purchases", by: "vendor", period: "this_year" });
    expect(r?.totals).toEqual([null, r?.summary?.total]);
    expect(await exportRows(db, org.wholesaler, "summary", { measure: "payments", by: "item" })).toBeNull();
  }, 60_000);

  it("is asked in the assistant, in words", async () => {
    const ctx = { orgId: org.wholesaler, userId, role: "owner", locked: false } as never;
    const r = await interpret(db, ctx, "sales by customer this quarter", { pathname: "/" });
    expect(r).toMatchObject({ type: "figure", name: "Sales by customer, this quarter", summary: { spec: { measure: "sales", by: "customer", period: "this_quarter" } } });
    const bad = await interpret(db, ctx, "payments by product", { pathname: "/" });
    expect(bad).toMatchObject({ type: "help", message: "Payments received can be broken down by customer, month or week." });
  }, 60_000);

  it("maps other words through the model, where there is one, to the same question; the model never sums", async () => {
    expect(await askNumbers("who got most of our money this autumn", "2026-12-09")).toBeNull();
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      asked.push(String(body.messages[0].content));
      return new Response(JSON.stringify({ model: "claude-sonnet-5-5", content: [{ type: "text", text: "purchases by vendor last quarter" }] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    try {
      expect(await askNumbers("who got most of our money this autumn", "2026-12-09")).toEqual({ measure: "purchases", by: "vendor", period: "last_quarter" });
      expect(asked[0]).toContain("who got most of our money this autumn");
      // Words the rules read never reach the model.
      expect(await askNumbers("sales by customer this quarter", "2026-12-09")).toEqual({ measure: "sales", by: "customer", period: "this_quarter" });
      expect(asked).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
      delete process.env.ANTHROPIC_API_KEY;
    }
  }, 60_000);
});
