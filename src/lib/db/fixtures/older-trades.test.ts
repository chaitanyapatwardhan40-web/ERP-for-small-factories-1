import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { customers, invoices, projects } from "@/lib/db/schema";
import { balanceOfSubtype, profitAndLoss } from "@/modules/books/service";
import { registerUser } from "@/modules/platform/service";
import { listProjects } from "@/modules/projects/service";
import { shortageReport } from "@/modules/purchasing/service";
import { backorders } from "@/modules/sales/backorders";
import { addDays, today } from "@/lib/money";
import { seedServices, seedWholesaler } from "./older-trades";

/**
 * The wholesaler and the contractor, kept as fixtures for the parts of the
 * system only they use: backorders against a late supplier, a customer who is
 * behind, projects with timesheets and work waiting to be invoiced.
 */
let db: Db;
const org = { trade: "", serve: "" };
const T = today();
const rows = <R>(res: unknown) => (res as { rows: R[] }).rows;

beforeAll(async () => {
  db = await createTestDb();
  const owner = await registerUser(db, { email: "owner@older.example", name: "Maria Castellano", password: "a long enough phrase" });
  const office = await registerUser(db, { email: "office@older.example", name: "Dan Whitfield", password: "a long enough phrase" });
  const floor = await registerUser(db, { email: "floor@older.example", name: "Pat Nguyen", password: "a long enough phrase" });
  org.trade = (await seedWholesaler(db, { owner, office, floor })).id;
  org.serve = (await seedServices(db, { owner, office, floor })).id;
}, 600_000);

describe("the older trades", () => {
  it("gives the wholesaler backorders, a late supplier and a customer who is behind", async () => {
    const b = await backorders(db, org.trade, T);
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
    const total = days.reduce((n, d) => n + d.h, 0);
    expect(total / (5 * 55 * 8)).toBeGreaterThan(0.75);
  });

  it("keeps both sets of books in balance, in the black and in cash", async () => {
    for (const id of Object.values(org)) {
      const [tb] = rows<{ d: number; c: number }>(await db.execute(sql`select coalesce(sum(debit),0)::float d, coalesce(sum(credit),0)::float c from journal_lines where org_id = ${id}`));
      expect(Math.abs(tb.d - tb.c)).toBeLessThan(0.005);
      const pl = await profitAndLoss(db, id, addDays(T, -200), T);
      expect(pl.netIncome).toBeGreaterThan(0);
      expect(await balanceOfSubtype(db, id, "cash")).toBeGreaterThan(0);
    }
  });
});
