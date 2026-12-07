import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { customers, dailySales, invoices, orgs, periods, projects, timeEntries } from "@/lib/db/schema";
import { profitAndLoss, balanceOfSubtype } from "@/modules/books/service";
import { listProjects } from "@/modules/projects/service";
import { shortageReport } from "@/modules/purchasing/service";
import { backorders } from "@/modules/sales/backorders";
import { addDays, today } from "@/lib/money";
import { seedDemo } from "./seed";
import { daysBetween, rollForward } from "./demo-clock";

/**
 * The four sample companies, built exactly the way the demo builds them. Slow
 * for a unit test (it writes several thousand documents), but it is the only
 * check that the demo a visitor opens hangs together.
 */
let db: Db;
const org: Record<"make" | "trade" | "serve" | "counter", string> = { make: "", trade: "", serve: "", counter: "" };
const T = today();

const rows = <R>(res: unknown) => (res as { rows: R[] }).rows;

beforeAll(async () => {
  db = await createTestDb();
  await seedDemo(db);
  const byType = rows<{ id: string; t: string }>(await db.execute(sql`select id, settings->>'businessType' t from orgs`));
  const find = (t: string) => byType.find((o) => o.t === t)!.id;
  org.make = find("manufacturer");
  org.trade = find("wholesaler");
  org.serve = find("services");
  org.counter = find("cafe");
}, 600_000);

describe("sample companies", () => {
  it("prices the sample factory's work above its cost, and can build the walkthrough's job", async () => {
    const made = rows<{ sku: string; std: number; price: number }>(await db.execute(sql`select sku, standard_cost::float std, sales_price::float price from items where org_id = ${org.make} and type = 'make'`));
    expect(made.length).toBeGreaterThan(10);
    for (const it of made) expect(it.price, it.sku).toBeGreaterThan(it.std * 1.2);
    const lists = rows<{ sku: string; std: number; price: number }>(
      await db.execute(sql`select i.sku, i.standard_cost::float std, cp.unit_price::float price from customer_prices cp join items i on i.id = cp.item_id where cp.org_id = ${org.make}`),
    );
    for (const l of lists) expect(l.price, l.sku).toBeGreaterThan(l.std * 1.15);
    // Shipped work earns a believable gross margin: sales less the cost of what was sold.
    const sales = await balanceOfSubtype(db, org.make, "revenue");
    const cogs = await balanceOfSubtype(db, org.make, "cogs");
    expect((sales - cogs) / sales).toBeGreaterThan(0.18);
    expect((sales - cogs) / sales).toBeLessThan(0.45);
    // The walkthrough builds 30 sensor kits: two pods and one control box each, already made.
    const onShelf = rows<{ sku: string; qty: number }>(
      await db.execute(sql`select i.sku, coalesce(sum(t.qty), 0)::float qty from items i left join inventory_transactions t on t.item_id = i.id where i.org_id = ${org.make} and i.sku in ('SA-SENSOR-POD', 'SA-CTRL-BOX') group by i.sku`),
    );
    expect(onShelf.find((r) => r.sku === "SA-SENSOR-POD")!.qty).toBeGreaterThanOrEqual(60);
    expect(onShelf.find((r) => r.sku === "SA-CTRL-BOX")!.qty).toBeGreaterThanOrEqual(30);
  });

  it("keeps every company's books in balance, in the black and in cash", async () => {
    for (const id of Object.values(org)) {
      const [tb] = rows<{ d: number; c: number }>(await db.execute(sql`select coalesce(sum(debit),0)::float d, coalesce(sum(credit),0)::float c from journal_lines where org_id = ${id}`));
      expect(Math.abs(tb.d - tb.c)).toBeLessThan(0.005);
      const pl = await profitAndLoss(db, id, addDays(T, -200), T);
      expect(pl.totalRevenue).toBeGreaterThan(40000);
      expect(pl.netIncome).toBeGreaterThan(0);
      expect(await balanceOfSubtype(db, id, "cash")).toBeGreaterThan(0);
      // Nothing is dated after the day the data was generated.
      const [future] = rows<{ n: number }>(await db.execute(sql`select count(*)::int n from journal_entries where org_id = ${id} and entry_date > ${T}::date`));
      expect(future.n).toBe(0);
    }
  });

  it("never leaves a shelf below zero, and values stock the way the ledger does", async () => {
    for (const id of [org.trade, org.counter]) {
      const stock = rows<{ sku: string; qty: number; value: number }>(
        await db.execute(sql`select i.sku, sum(t.qty)::float qty, sum(t.qty * t.unit_cost)::float value from items i join inventory_transactions t on t.item_id = i.id where i.org_id = ${id} group by i.sku`),
      );
      expect(stock.filter((s) => s.qty < -0.0001).map((s) => s.sku)).toEqual([]);
      const value = stock.reduce((n, s) => n + s.value, 0);
      const ledger = await balanceOfSubtype(db, id, "inventory");
      expect(Math.abs(value - ledger)).toBeLessThan(Math.max(5, ledger * 0.01));
    }
  });

  it("gives the wholesaler backorders, a late supplier and a customer who is behind", async () => {
    const b = await backorders(db, org.trade, T);
    // Exactly the two lines the walkthrough talks about.
    expect(b.lines.map((l) => l.sku).sort()).toEqual(["GLS-WINE-12", "TOGO-CLAM-9"]);
    const wine = b.lines.find((l) => l.sku === "GLS-WINE-12")!;
    expect(wine.short).toBe(60);
    expect(wine.incoming[0]).toMatchObject({ kind: "po", late: false });
    const clam = b.lines.find((l) => l.sku === "TOGO-CLAM-9")!;
    expect(clam.short).toBe(25);
    expect(clam.incoming.some((i) => i.late)).toBe(true);
    const [diner] = await db.select().from(customers).where(and(eq(customers.orgId, org.trade), eq(customers.name, "Dockside Diner")));
    const overdue = await db.select().from(invoices).where(and(eq(invoices.customerId, diner.id), eq(invoices.status, "issued"), sql`${invoices.dueDate} < ${T}`));
    expect(overdue.length).toBeGreaterThanOrEqual(1);
    expect((await shortageReport(db, org.trade)).length).toBeGreaterThan(0);
  });

  it("gives the contractor full weeks, one job over its hours and work waiting to be invoiced", async () => {
    const all = await db.select().from(projects).where(eq(projects.orgId, org.serve));
    expect(all).toHaveLength(15);
    const open = await listProjects(db, org.serve, { status: "open" });
    const ev = open.find((r) => r.p.name.startsWith("EV chargers"))!;
    expect(ev.s.hoursUsedPct).toBeGreaterThan(130);
    const fitout = open.find((r) => r.p.name.startsWith("Tenant fit-out"))!;
    expect(fitout.s.unbilled).toBeGreaterThan(10000);
    const days = rows<{ h: number }>(await db.execute(sql`select sum(hours)::float h from time_entries where org_id = ${org.serve} group by employee_id, work_date`));
    expect(Math.max(...days.map((d) => d.h))).toBeLessThanOrEqual(10.5);
    // Five people in the field for eleven weeks: most of their hours are on a job.
    const total = days.reduce((n, d) => n + d.h, 0);
    expect(total / (5 * 55 * 8)).toBeGreaterThan(0.75);
  });

  it("gives the café a posted day for each of the last 35 days", async () => {
    const days = await db.select().from(dailySales).where(and(eq(dailySales.orgId, org.counter), eq(dailySales.status, "posted")));
    expect(days).toHaveLength(35);
    expect(days.map((d) => d.saleDate).sort().at(-1)).toBe(addDays(T, -1));
    const sales = days.reduce((n, d) => n + Number(d.subtotal), 0);
    const used = days.reduce((n, d) => n + Number(d.cogs), 0);
    // Coffee shop food cost: a fifth to a third of sales.
    expect(used / sales).toBeGreaterThan(0.18);
    expect(used / sales).toBeLessThan(0.33);
  });
});

describe("demo clock", () => {
  it("counts whole days between dates", () => {
    expect(daysBetween("2026-12-28", "2027-01-03")).toBe(6);
    expect(daysBetween("2026-03-07", "2026-03-09")).toBe(2);
    expect(daysBetween("2026-12-04", "2026-12-04")).toBe(0);
  });

  it("moves every date forward together and leaves the calendar alone", async () => {
    const before = {
      sale: (await db.select({ d: sql<string>`max(${dailySales.saleDate})` }).from(dailySales))[0].d,
      time: (await db.select({ d: sql<string>`max(${timeEntries.workDate})` }).from(timeEntries))[0].d,
      period: (await db.select({ d: sql<string>`min(${periods.startDate})` }).from(periods))[0].d,
      due: (await db.select({ d: sql<string>`min(${invoices.dueDate})` }).from(invoices))[0].d,
    };
    expect(await rollForward(db, T)).toBe(0);
    expect(await rollForward(db, addDays(T, 4))).toBe(4);
    expect((await db.select({ d: sql<string>`max(${dailySales.saleDate})` }).from(dailySales))[0].d).toBe(addDays(before.sale, 4));
    expect((await db.select({ d: sql<string>`max(${timeEntries.workDate})` }).from(timeEntries))[0].d).toBe(addDays(before.time, 4));
    expect((await db.select({ d: sql<string>`min(${invoices.dueDate})` }).from(invoices))[0].d).toBe(addDays(before.due, 4));
    expect((await db.select({ d: sql<string>`min(${periods.startDate})` }).from(periods))[0].d).toBe(before.period);
    const [o] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, org.counter));
    expect(o.settings.demoBuiltOn).toBe(addDays(T, 4));
    // Creation and edit times come back behind the clock, so new work sorts first.
    const [ahead] = rows<{ n: number }>(await db.execute(sql`select count(*)::int n from sales_orders where created_at > now() or updated_at > now()`));
    expect(ahead.n).toBe(0);
    const [audit] = rows<{ n: number }>(await db.execute(sql`select count(*)::int n from audit_log where created_at > now()`));
    expect(audit.n).toBe(0);
    // Already current: a second start on the same day changes nothing.
    expect(await rollForward(db, addDays(T, 4))).toBe(0);
    // The books still balance after the move.
    const [tb] = rows<{ d: number; c: number }>(await db.execute(sql`select coalesce(sum(debit),0)::float d, coalesce(sum(credit),0)::float c from journal_lines`));
    expect(Math.abs(tb.d - tb.c)).toBeLessThan(0.005);
  });
});
