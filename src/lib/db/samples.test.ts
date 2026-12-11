import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { attachments, invoices, items, ncrs, orgs, periods, quoteLines, quotes, routingOperations, routings, salesOrders, workOrders } from "@/lib/db/schema";
import { profitAndLoss, balanceOfSubtype } from "@/modules/books/service";
import { partHistories } from "@/modules/sales/history";
import { addDays, today } from "@/lib/money";
import { seedDemo } from "./seed";
import { JOB_SHOP } from "./seed-jobshop";
import { daysBetween, rollForward } from "./demo-clock";

/**
 * The sample companies, built exactly the way the demo builds them. Slow
 * for a unit test (it writes several thousand documents), but it is the only
 * check that the demo a visitor opens hangs together.
 */
let db: Db;
const org: Record<"make" | "shop", string> = { make: "", shop: "" };
const T = today();

const rows = <R>(res: unknown) => (res as { rows: R[] }).rows;

beforeAll(async () => {
  db = await createTestDb();
  await seedDemo(db);
  const byType = rows<{ id: string; t: string }>(await db.execute(sql`select id, settings->>'businessType' t from orgs`));
  const find = (t: string) => byType.find((o) => o.t === t)!.id;
  org.make = find("manufacturer");
  org.shop = find("machining");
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
    for (const id of [org.make, org.shop]) {
      const stock = rows<{ sku: string; qty: number; value: number }>(
        await db.execute(sql`select i.sku, sum(t.qty)::float qty, sum(t.qty * t.unit_cost)::float value from items i join inventory_transactions t on t.item_id = i.id where i.org_id = ${id} group by i.sku`),
      );
      expect(stock.filter((s) => s.qty < -0.0001).map((s) => s.sku)).toEqual([]);
      const value = stock.reduce((n, s) => n + s.value, 0);
      const ledger = await balanceOfSubtype(db, id, "inventory");
      expect(Math.abs(value - ledger)).toBeLessThan(Math.max(5, ledger * 0.01));
    }
  });

  it("gives the job shop parts it makes again and again, with what each sold for and how its last job ran", async () => {
    const [o] = await db.select().from(orgs).where(eq(orgs.id, org.shop));
    expect(o.name).toBe(JOB_SHOP);
    const made = rows<{ sku: string; std: number; price: number }>(await db.execute(sql`select sku, standard_cost::float std, sales_price::float price from items where org_id = ${org.shop} and type = 'make'`));
    expect(made.length).toBeGreaterThanOrEqual(10);
    for (const it of made) expect(it.price, it.sku).toBeGreaterThan(it.std * 1.3);
    const hist = await partHistories(db, org.shop);
    const [plate] = await db.select().from(items).where(and(eq(items.orgId, org.shop), eq(items.sku, "CR-4410")));
    const h = hist[plate.id];
    expect(h.lastSale!.qty).toBe(50);
    // The gripper plate's mill step always runs over: the history says so when it is quoted again.
    expect(h.lastJob!.actualHours).toBeGreaterThan(h.lastJob!.estHours * 1.05);
    // Each customer part has the customer's drawing at its revision.
    const drawings = await db.select().from(attachments).where(and(eq(attachments.orgId, org.shop), eq(attachments.entityType, "item"), eq(attachments.kind, "drawing")));
    expect(drawings.length).toBeGreaterThanOrEqual(7);
    expect(drawings.find((d) => d.entityId === plate.id)).toMatchObject({ filename: "CR-4410-C.pdf", revision: "C" });
  });

  it("made TM-3301 from a won quote for a part never made before, and has another such quote out", async () => {
    const [part] = await db.select().from(items).where(and(eq(items.orgId, org.shop), eq(items.sku, "TM-3301")));
    expect(part).toMatchObject({ type: "make", revision: "B" });
    const [won] = await db.select().from(quotes).where(and(eq(quotes.orgId, org.shop), eq(quotes.status, "accepted")));
    const [line] = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, won.id));
    expect([line.itemId, line.partNo]).toEqual([part.id, "TM-3301"]);
    const [rt] = await db.select().from(routings).where(eq(routings.itemId, part.id));
    expect((await db.select().from(routingOperations).where(eq(routingOperations.routingId, rt.id))).map((r) => r.name)).toEqual(["Laser cut", "Form", "Weld tab", "Passivate", "Inspect"]);
    expect((await db.select().from(attachments).where(and(eq(attachments.entityType, "item"), eq(attachments.entityId, part.id)))).map((a) => a.filename)).toContain("TM-3301-B.pdf");
    const [order] = await db.select().from(salesOrders).where(eq(salesOrders.quoteId, won.id));
    expect(order.status).toBe("invoiced");
    expect(await db.select().from(invoices).where(and(eq(invoices.orderId, order.id), eq(invoices.status, "paid")))).toHaveLength(1);
    // Out now: a repeat part and a new one with its estimate, two quantities and the drawing.
    const [out] = await db.select().from(quotes).where(and(eq(quotes.orgId, org.shop), eq(quotes.status, "sent")));
    const lines = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, out.id));
    const door = lines.find((l) => l.partNo === "LPM-260")!;
    expect(door.estimate!.steps).toHaveLength(5);
    expect(door.breaks.map((b) => b.qty)).toEqual([25]);
    expect(Number(door.unitPrice)).toBeGreaterThan(door.breaks[0].unitPrice);
    expect(await db.select().from(attachments).where(and(eq(attachments.entityType, "quote-line"), eq(attachments.entityId, door.id)))).toHaveLength(1);
    expect(lines.find((l) => l.itemId)!.itemId).toBeTruthy();
  });

  it("has an NCR open with the anodizer and one closed, jobs on the floor, and its own products on the order page", async () => {
    const list = await db.select().from(ncrs).where(eq(ncrs.orgId, org.shop));
    expect(list.map((n) => [n.status, n.disposition]).sort()).toEqual([
      ["closed", "scrap"],
      ["open", "return_to_vendor"],
    ]);
    expect((await db.select().from(workOrders).where(and(eq(workOrders.orgId, org.shop), eq(workOrders.status, "in_progress")))).length).toBeGreaterThanOrEqual(5);
    const [o] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, org.shop));
    expect(o.settings.orderPage).toMatchObject({ enabled: true, key: "millbrook-machine" });
    const online = rows<{ sku: string; qty: number }>(await db.execute(sql`select i.sku, coalesce(sum(t.qty), 0)::float qty from items i left join inventory_transactions t on t.item_id = i.id where i.org_id = ${org.shop} and i.sold_online group by i.sku order by i.sku`));
    expect(online.map((x) => x.sku)).toEqual(["FP-1218", "SJ-6-AL", "TSN-12"]);
    for (const x of online) expect(x.qty, x.sku).toBeGreaterThan(0);
    // Its stock is bought by the piece and used by the part: 16 parts from one plate.
    const [jaw] = await db.select().from(items).where(and(eq(items.orgId, org.shop), eq(items.sku, "SJ-6-AL")));
    const [bom] = rows<{ qty: number; notes: string }>(await db.execute(sql`select l.qty::float qty, l.notes from bom_lines l join bom_revisions r on r.id = l.bom_revision_id where r.item_id = ${jaw.id}`));
    expect(bom).toEqual({ qty: 0.0625, notes: "16 parts from one" });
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
      ordered: (await db.select({ d: sql<string>`max(${salesOrders.orderDate})` }).from(salesOrders))[0].d,
      period: (await db.select({ d: sql<string>`min(${periods.startDate})` }).from(periods))[0].d,
      due: (await db.select({ d: sql<string>`min(${invoices.dueDate})` }).from(invoices))[0].d,
    };
    expect(await rollForward(db, T)).toBe(0);
    expect(await rollForward(db, addDays(T, 4))).toBe(4);
    expect((await db.select({ d: sql<string>`max(${salesOrders.orderDate})` }).from(salesOrders))[0].d).toBe(addDays(before.ordered, 4));
    expect((await db.select({ d: sql<string>`min(${invoices.dueDate})` }).from(invoices))[0].d).toBe(addDays(before.due, 4));
    expect((await db.select({ d: sql<string>`min(${periods.startDate})` }).from(periods))[0].d).toBe(before.period);
    const [o] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, org.shop));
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
