import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { bomLines, bomRevisions, customers, employees, invoices, items, journalLines, locations, orgs, projectExpenses, timeEntries, users } from "@/lib/db/schema";
import { balanceOfSubtype, seedBooks } from "@/modules/books/service";
import { moveStock, onHand } from "@/modules/inventory/service";
import { addExpense, createProject, deleteProject, invoiceProject, logTime, projectFromQuote, projectSummary, setProjectStatus, startTimer, stopTimer, unbilled } from "@/modules/projects/service";
import { recordDailySale, retailSummary, voidDailySale } from "@/modules/retail/service";
import { createInvoiceFromShipment, shipOrderInFull, voidInvoice } from "@/modules/shipping/service";
import { createQuote } from "@/modules/sales/service";
import { BUSINESS_TYPES, labelsFor, modesOf, typeLabel } from "@/lib/modes";
import { hiddenByModes, navFor } from "@/lib/nav";
import { backorders } from "@/modules/sales/backorders";
import { confirmOrder, createOrder, deleteOrder } from "@/modules/sales/service";
import { createPurchaseOrder, setPoStatus } from "@/modules/purchasing/service";
import { vendors } from "@/lib/db/schema";
import { helpFor, searchHelp } from "@/content/help";
import { PATHS, pathFor } from "@/content/walkthrough";
import { GUIDES, FIND_YOURS, guideFor } from "@/content/business";

let db: Db;
let actor: { orgId: string; userId: string };
const id: Record<string, string> = {};
const D = "2026-11-18";

async function balanced() {
  const [row] = await db
    .select({ d: sql<number>`coalesce(sum(${journalLines.debit}),0)`.mapWith(Number), c: sql<number>`coalesce(sum(${journalLines.credit}),0)`.mapWith(Number) })
    .from(journalLines)
    .where(eq(journalLines.orgId, actor.orgId));
  return Math.abs(row.d - row.c) < 0.005;
}

beforeAll(async () => {
  db = await createTestDb();
  const [org] = await db.insert(orgs).values({ name: "Modes Co", slug: "modes", settings: { defaultTaxRatePct: 8 } }).returning();
  const [user] = await db.insert(users).values({ email: "o@modes.test", name: "Owner", passwordHash: "x" }).returning();
  actor = { orgId: org.id, userId: user.id };
  await seedBooks(db, org.id, 2026);
  const [loc] = await db.insert(locations).values({ orgId: org.id, code: "MAIN", name: "Main stock" }).returning();
  id.loc = loc.id;
  const [cust] = await db.insert(customers).values({ orgId: org.id, code: "C1", name: "Mill Street Properties", termsDays: 30 }).returning();
  id.cust = cust.id;
  const [e1] = await db.insert(employees).values({ orgId: org.id, name: "Dana Reyes", hourlyRate: 30, billRate: 90 }).returning();
  const [e2] = await db.insert(employees).values({ orgId: org.id, name: "Sam Ortiz", hourlyRate: 20, billRate: 60 }).returning();
  id.dana = e1.id;
  id.sam = e2.id;
});

describe("modes", () => {
  it("gives each kind of business its own menu", () => {
    const of = (t: string) => BUSINESS_TYPES.find((b) => b.id === t)!.modes;
    const hrefs = (t: string) => navFor(of(t)).flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs("manufacturer")).toContain("/work-orders");
    expect(hrefs("manufacturer")).not.toContain("/projects");
    expect(hrefs("services")).toContain("/projects");
    expect(hrefs("services")).toContain("/time");
    expect(hrefs("services")).not.toContain("/work-orders");
    expect(hrefs("services")).not.toContain("/inventory");
    expect(hrefs("wholesaler")).toContain("/inventory");
    expect(hrefs("wholesaler")).not.toContain("/shop-floor");
    expect(hrefs("cafe")).toContain("/sales");
    expect(hrefs("cafe")).not.toContain("/work-orders");
    // The same screen is never listed twice, and core screens are always there.
    for (const t of BUSINESS_TYPES) {
      const h = hrefs(t.id);
      expect(new Set(h).size).toBe(h.length);
      for (const core of ["/", "/customers", "/quotes", "/vendors", "/purchasing", "/invoices", "/bills", "/books", "/people", "/settings"]) expect(h).toContain(core);
    }
    expect(navFor(of("cafe")).flatMap((g) => g.items).find((i) => i.href === "/items")!.label).toBe("Menu & stock");
    expect(hiddenByModes("/work-orders/abc", of("services"))).toBe(true);
    expect(hiddenByModes("/projects/abc", of("services"))).toBe(false);
    expect(hiddenByModes("/items/abc", of("services"))).toBe(false);
    expect(hiddenByModes("/customers", of("cafe"))).toBe(false);
    // A company from before modes existed behaves as a maker who keeps stock.
    expect(modesOf({})).toMatchObject({ make: true, stock: true, serve: false, retail: false });
  });
});

describe("projects", () => {
  it("bills time and expenses, then puts them back when the invoice is voided", async () => {
    const p = await createProject(db, actor, { name: "Panel upgrade", customerId: id.cust, billing: "tm", expenseMarkupPct: 10, budgetHours: 5, tasks: [{ name: "Rough-in" }, { name: "Finish" }] });
    expect(p.number).toBe("PRJ-00001");
    await logTime(db, actor, { projectId: p.id, employeeId: id.dana, workDate: D, hours: 4 });
    await logTime(db, actor, { projectId: p.id, employeeId: id.sam, workDate: D, hours: 2, billable: false });
    await addExpense(db, actor, { projectId: p.id, expenseDate: D, description: "Breakers", amount: 100 });
    const u = await unbilled(db, actor.orgId, p.id);
    expect(u.timeAmount).toBe(360);
    expect(u.expenseAmount).toBe(110);
    let s = await projectSummary(db, actor.orgId, p.id);
    expect(s.hours).toBe(6);
    expect(s.cost).toBe(4 * 30 + 2 * 20 + 100);
    expect(s.unbilled).toBe(470);
    expect(s.hoursUsedPct).toBe(120);
    const inv = await invoiceProject(db, actor, { projectId: p.id, issueDate: D });
    expect(Number(inv.subtotal)).toBe(470);
    expect(inv.projectId).toBe(p.id);
    expect(await balanceOfSubtype(db, actor.orgId, "accounts_receivable")).toBe(470);
    s = await projectSummary(db, actor.orgId, p.id);
    expect(s.billed).toBe(470);
    expect(s.unbilled).toBe(0);
    expect(s.margin).toBe(470 - 260);
    await expect(invoiceProject(db, actor, { projectId: p.id, issueDate: D })).rejects.toThrow(/Nothing unbilled/);
    await expect(deleteProject(db, actor, p.id)).rejects.toThrow(/time, expenses or invoices/);
    await voidInvoice(db, actor, inv.id, "wrong date");
    expect((await unbilled(db, actor.orgId, p.id)).total).toBe(470);
    expect(await balanceOfSubtype(db, actor.orgId, "accounts_receivable")).toBe(0);
    expect((await db.select().from(timeEntries).where(and(eq(timeEntries.projectId, p.id), eq(timeEntries.billed, true)))).length).toBe(0);
    expect((await db.select().from(projectExpenses).where(and(eq(projectExpenses.projectId, p.id), eq(projectExpenses.billed, true)))).length).toBe(0);
    expect(await balanced()).toBe(true);
    id.tm = p.id;
  });

  it("bills a fixed price in stages and rounds a timer to six minutes", async () => {
    const p = await createProject(db, actor, { name: "Lighting retrofit", customerId: id.cust, billing: "fixed", budgetAmount: 5000 });
    await expect(invoiceProject(db, actor, { projectId: p.id, issueDate: D })).rejects.toThrow(/amount/);
    const inv = await invoiceProject(db, actor, { projectId: p.id, issueDate: D, amount: 2000, description: "Deposit" });
    expect(Number(inv.total)).toBe(2000);
    const s = await projectSummary(db, actor.orgId, p.id);
    expect(s.billed).toBe(2000);
    expect(s.unbilled).toBe(3000);
    const t = await startTimer(db, actor, { projectId: p.id, employeeId: id.dana });
    // A second timer for the same person stops the first.
    const t2 = await startTimer(db, actor, { projectId: id.tm, employeeId: id.dana });
    const [first] = await db.select().from(timeEntries).where(eq(timeEntries.id, t.id));
    expect(first.endedAt).not.toBeNull();
    const stopped = await stopTimer(db, actor, t2.id, new Date(t2.startedAt!.getTime() + 93 * 60_000));
    expect(Number(stopped.hours)).toBe(1.6);
    await setProjectStatus(db, actor, p.id, "complete");
    await expect(logTime(db, actor, { projectId: p.id, employeeId: id.dana, hours: 1 })).rejects.toThrow(/complete/);
  });

  it("measures a fixed-price job by the work done, not by the deposit", async () => {
    const p = await createProject(db, actor, { name: "EV chargers", customerId: id.cust, billing: "fixed", budgetAmount: 6000, budgetHours: 40 });
    await invoiceProject(db, actor, { projectId: p.id, issueDate: D, amount: 1800, description: "Deposit, 30%" });
    // Half the hours in: half the price earned, whatever has been billed.
    await logTime(db, actor, { projectId: p.id, employeeId: id.dana, workDate: D, hours: 20 });
    let s = await projectSummary(db, actor.orgId, p.id);
    expect(s).toMatchObject({ billed: 1800, earned: 3000, cost: 600, margin: 2400, marginPct: 80, hoursUsedPct: 50 });
    // Past the hour budget the price is all there is: every extra hour comes out of the margin.
    for (const day of ["2026-11-19", "2026-11-20"]) await logTime(db, actor, { projectId: p.id, employeeId: id.dana, workDate: day, hours: 20 });
    s = await projectSummary(db, actor.orgId, p.id);
    expect(s).toMatchObject({ earned: 6000, cost: 1800, margin: 4200, hoursUsedPct: 150 });
    // Closed: what was actually billed is what it earned.
    await setProjectStatus(db, actor, p.id, "complete");
    s = await projectSummary(db, actor.orgId, p.id);
    expect(s).toMatchObject({ earned: 1800, margin: 0 });
  });

  it("turns a won quote into a project", async () => {
    const q = await createQuote(db, actor, { customerId: id.cust, quoteDate: D, lines: [{ description: "EV charger install", qty: 1, unitPrice: 1800 }, { description: "Permit and inspection", qty: 1, unitPrice: 250 }] });
    const p = await projectFromQuote(db, actor, q.id, { billing: "fixed", customerPo: "MSP-77" });
    expect(Number(p.budgetAmount)).toBe(2050);
    expect(p.quoteId).toBe(q.id);
    await expect(projectFromQuote(db, actor, q.id)).rejects.toThrow(/already accepted/);
    const [inv] = await db.select().from(invoices).where(eq(invoices.projectId, p.id));
    expect(inv).toBeUndefined();
  });
});

describe("counter sales", () => {
  it("posts a day: revenue, tax, the till, and the ingredients each recipe uses", async () => {
    const mk = async (sku: string, name: string, type: "buy" | "make", cost: number, price = 0) => {
      const [it] = await db.insert(items).values({ orgId: actor.orgId, sku, name, type, uom: "ea", standardCost: cost, lastCost: cost, salesPrice: price }).returning();
      return it.id;
    };
    const beans = await mk("BEANS", "Espresso beans (g)", "buy", 0.02);
    const milk = await mk("MILK", "Whole milk (ml)", "buy", 0.001);
    const cup = await mk("CUP-12", "Cup 12oz", "buy", 0.1);
    const croissant = await mk("CROISSANT", "Butter croissant", "buy", 1.5, 3.75);
    const latte = await mk("LATTE-12", "Latte 12oz", "make", 0, 5);
    const [rev] = await db.insert(bomRevisions).values({ orgId: actor.orgId, itemId: latte, rev: "A", status: "active" }).returning();
    await db.insert(bomLines).values([
      { orgId: actor.orgId, bomRevisionId: rev.id, componentItemId: beans, qty: 18 },
      { orgId: actor.orgId, bomRevisionId: rev.id, componentItemId: milk, qty: 240 },
      { orgId: actor.orgId, bomRevisionId: rev.id, componentItemId: cup, qty: 1 },
    ]);
    for (const [itemId, qty, cost] of [[beans, 1000, 0.02], [milk, 10000, 0.001], [cup, 100, 0.1], [croissant, 12, 1.5]] as [string, number, number][]) {
      await moveStock(db, { orgId: actor.orgId, itemId, locationId: id.loc, qty, unitCost: cost, type: "receipt", refType: "opening", date: D, glEvent: "inventory.opening" });
    }
    const cashBefore = await balanceOfSubtype(db, actor.orgId, "cash");
    const revBefore = await balanceOfSubtype(db, actor.orgId, "revenue");
    const invBefore = await balanceOfSubtype(db, actor.orgId, "inventory");
    const sale = await recordDailySale(db, actor, { saleDate: D, lines: [{ itemId: latte, qty: 10 }, { itemId: croissant, qty: 4 }], cash: 20, card: 50, locationId: id.loc });
    expect(sale.status).toBe("posted");
    expect(Number(sale.subtotal)).toBe(65);
    expect(Number(sale.tax)).toBe(5.2);
    expect(Number(sale.total)).toBe(70.2);
    expect(Number(sale.cashVariance)).toBe(-0.2);
    expect(Number(sale.cogs)).toBe(13);
    expect(await onHand(db, actor.orgId, beans)).toBe(820);
    expect(await onHand(db, actor.orgId, milk)).toBe(7600);
    expect(await onHand(db, actor.orgId, cup)).toBe(90);
    expect(await onHand(db, actor.orgId, croissant)).toBe(8);
    expect(await balanceOfSubtype(db, actor.orgId, "cash")).toBe(cashBefore + 70);
    expect(await balanceOfSubtype(db, actor.orgId, "revenue")).toBe(revBefore + 65);
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(invBefore - 13);
    expect(await balanced()).toBe(true);
    const r = await retailSummary(db, actor.orgId, 7, D);
    expect(r.revenue).toBe(65);
    expect(r.marginPct).toBe(80);
    expect(r.top[0].description).toBe("Latte 12oz");
    await voidDailySale(db, actor, sale.id, "counted wrong");
    expect(await onHand(db, actor.orgId, beans)).toBe(1000);
    expect(await onHand(db, actor.orgId, croissant)).toBe(12);
    expect(await balanceOfSubtype(db, actor.orgId, "cash")).toBe(cashBefore);
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(invBefore);
    expect(await balanced()).toBe(true);
    id.latte = latte;
    id.croissant = croissant;
    id.beans = beans;
    id.milk = milk;
    id.cup = cup;
  });

  it("ships a catering order of something made from a recipe by using up the recipe", async () => {
    // This company runs no work orders: a latte is put together when it sells.
    const [org] = await db.select().from(orgs).where(eq(orgs.id, actor.orgId));
    await db.update(orgs).set({ settings: { ...org.settings, modes: { make: false, stock: true, retail: true } } }).where(eq(orgs.id, actor.orgId));
    const order = await createOrder(db, actor, { customerId: id.cust, orderDate: D, promisedDate: D, lines: [{ itemId: id.latte, qty: 20 }, { itemId: id.croissant, qty: 6 }] });
    await confirmOrder(db, actor, order.id, { overrideCredit: true });
    // Nothing is "short": there is no shelf of lattes to run out of.
    expect((await backorders(db, actor.orgId, D)).lines.map((l) => l.sku)).not.toContain("LATTE-12");
    const invBefore = await balanceOfSubtype(db, actor.orgId, "inventory");
    const sh = await shipOrderInFull(db, actor, order.id, id.loc, { shippedAt: new Date(`${D}T09:00:00`) });
    expect(await onHand(db, actor.orgId, id.latte)).toBe(0);
    expect(await onHand(db, actor.orgId, id.beans)).toBe(1000 - 20 * 18);
    expect(await onHand(db, actor.orgId, id.milk)).toBe(10000 - 20 * 240);
    expect(await onHand(db, actor.orgId, id.cup)).toBe(100 - 20);
    expect(await onHand(db, actor.orgId, id.croissant)).toBe(12 - 6);
    // Cost of the sale: 20 lattes at 0.70 of ingredients each, 6 croissants at 1.50.
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(invBefore - 20 * 0.7 - 6 * 1.5);
    const inv = await createInvoiceFromShipment(db, actor, { shipmentId: sh.id, issueDate: D, taxRatePct: 8 });
    expect(Number(inv.subtotal)).toBe(20 * 5 + 6 * 3.75);
    expect(await balanced()).toBe(true);
    // A factory, by contrast, ships the finished item itself and refuses when there is none.
    await db.update(orgs).set({ settings: org.settings }).where(eq(orgs.id, actor.orgId));
    const again = await createOrder(db, actor, { customerId: id.cust, orderDate: D, promisedDate: D, lines: [{ itemId: id.latte, qty: 1 }] });
    await confirmOrder(db, actor, again.id, { overrideCredit: true });
    // As the screens do it: one transaction, so the refused shipment leaves nothing behind.
    await expect(db.transaction((tx) => shipOrderInFull(tx, actor, again.id, id.loc))).rejects.toThrow();
    await deleteOrder(db, actor, again.id);
  });
});

describe("backorders", () => {
  it("promises stock to the earliest date first and shows what is coming", async () => {
    const [glass] = await db.insert(items).values({ orgId: actor.orgId, sku: "GLASS", name: "Wine glass, case", type: "buy", uom: "case", standardCost: 30, salesPrice: 50 }).returning();
    const [towel] = await db.insert(items).values({ orgId: actor.orgId, sku: "TOWEL", name: "Bar towels", type: "buy", uom: "ea", standardCost: 9, salesPrice: 15 }).returning();
    const [vendor] = await db.insert(vendors).values({ orgId: actor.orgId, code: "V1", name: "ClearView Glass Co" }).returning();
    await moveStock(db, { orgId: actor.orgId, userId: actor.userId, itemId: glass.id, locationId: id.loc, qty: 10, unitCost: 30, type: "receipt", refType: "opening", date: D, glEvent: "inventory.opening" });
    await moveStock(db, { orgId: actor.orgId, userId: actor.userId, itemId: towel.id, locationId: id.loc, qty: 50, unitCost: 9, type: "receipt", refType: "opening", date: D, glEvent: "inventory.opening" });
    // Entered second but promised first: it gets the shelf.
    const later = await createOrder(db, actor, { customerId: id.cust, orderDate: "2026-11-10", promisedDate: "2026-11-25", lines: [{ itemId: glass.id, qty: 8 }, { itemId: towel.id, qty: 5 }] });
    const sooner = await createOrder(db, actor, { customerId: id.cust, orderDate: "2026-11-12", promisedDate: "2026-11-20", lines: [{ itemId: glass.id, qty: 6 }] });
    await confirmOrder(db, actor, later.id, { overrideCredit: true });
    await confirmOrder(db, actor, sooner.id, { overrideCredit: true });

    let b = await backorders(db, actor.orgId, "2026-11-18");
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0]).toMatchObject({ orderNumber: later.number, sku: "GLASS", open: 8, canShip: 4, short: 4, incoming: [] });
    expect(b.items[0]).toMatchObject({ sku: "GLASS", short: 4, onOrder: 0, toBuy: 4 });

    // A purchase order covers it; once its date has passed it reads as late.
    const po = await createPurchaseOrder(db, actor, { vendorId: vendor.id, orderDate: "2026-11-14", expectedDate: "2026-11-21", lines: [{ itemId: glass.id, qty: 24, unitCost: 30 }] });
    await setPoStatus(db, actor, po.id, "sent");
    b = await backorders(db, actor.orgId, "2026-11-18");
    expect(b.lines[0].incoming).toEqual([expect.objectContaining({ kind: "po", number: po.number, qty: 24, date: "2026-11-21", late: false })]);
    expect(b.items[0]).toMatchObject({ onOrder: 24, toBuy: 0, late: false });
    b = await backorders(db, actor.orgId, "2026-11-24");
    expect(b.lines[0].incoming[0].late).toBe(true);
    expect(b.items[0].late).toBe(true);
  });
});

describe("guides", () => {
  it("shows each business only the help and the walkthrough that fit it", () => {
    const of = (t: string) => BUSINESS_TYPES.find((b) => b.id === t)!;
    const slugs = (t: string) => helpFor(of(t).modes, of(t).id).map((e) => e.slug);
    expect(slugs("cafe")).toContain("daily-sales");
    expect(slugs("cafe")).toContain("recipe");
    expect(slugs("cafe")).not.toContain("work-order");
    expect(slugs("cafe")).not.toContain("project");
    expect(slugs("services")).toContain("project-invoice");
    expect(slugs("services")).not.toContain("daily-sales");
    expect(slugs("services")).not.toContain("stock");
    expect(slugs("wholesaler")).toContain("backorders");
    expect(slugs("wholesaler")).not.toContain("shop-floor");
    expect(slugs("manufacturer")).toContain("work-order");
    // One walkthrough each, never another trade's.
    for (const t of BUSINESS_TYPES) {
      const steps = slugs(t.id).filter((x) => x.startsWith("walkthrough-"));
      const path = pathFor(t.id).id;
      expect(steps.length).toBe(pathFor(t.id).steps.length);
      expect(steps.every((x) => x.startsWith(`walkthrough-${path}-`))).toBe(true);
    }
    // A how-to question is answered from the company's own entries.
    const cafe = helpFor(of("cafe").modes, "cafe");
    expect(searchHelp("enter the day's sales", 3, cafe)[0].slug).toBe("daily-sales");
    expect(searchHelp("invoice a project", 3, helpFor(of("services").modes, "services"))[0].slug).toBe("project-invoice");
    expect(searchHelp("clock in on the shop floor", 3, cafe).map((e) => e.slug)).not.toContain("shop-floor");
  });

  it("has a guide, a walkthrough and a sample company for each of the four trades", () => {
    expect(GUIDES.map((g) => g.type)).toEqual(["manufacturer", "wholesaler", "services", "cafe"]);
    for (const g of GUIDES) {
      const path = pathFor(g.type);
      expect(path.type).toBe(g.type);
      expect(path.sample).toBe(g.sample.name);
      expect(path.steps.length).toBeGreaterThanOrEqual(9);
      // Every screen a guide or a walkthrough step points at is in that trade's menu.
      const modes = BUSINESS_TYPES.find((b) => b.id === g.type)!.modes;
      for (const s of [...g.screens, ...path.steps.map((x) => x.where)]) expect(`${g.type} ${s.href} ${hiddenByModes(s.href, modes)}`).toBe(`${g.type} ${s.href} false`);
    }
    expect(new Set(PATHS.map((p) => p.id)).size).toBe(4);
    for (const r of FIND_YOURS) expect(guideFor(r.setUpAs).type).toBe(r.setUpAs);
    // Makers who sell online and mixed businesses follow the manufacturing path.
    expect(pathFor("online").id).toBe("make");
    expect(pathFor("other").id).toBe("make");
  });

  it("names things the way the trade does", () => {
    const of = (t: string) => BUSINESS_TYPES.find((b) => b.id === t)!.modes;
    expect(labelsFor(of("manufacturer")).bom).toBe("Bill of materials");
    expect(labelsFor(of("cafe")).bom).toBe("Recipe");
    expect(labelsFor(of("cafe")).items).toBe("Menu & stock");
    expect(typeLabel("make", of("cafe"))).toBe("made here");
    expect(typeLabel("make", of("manufacturer"))).toBe("make");
    expect(labelsFor(of("services")).employees).toBe("People");
  });
});
