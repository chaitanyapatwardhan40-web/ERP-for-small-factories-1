import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { bomLines, bomRevisions, customers, employees, invoices, items, journalLines, locations, orgs, projectExpenses, timeEntries, users } from "@/lib/db/schema";
import { balanceOfSubtype, seedBooks } from "@/modules/books/service";
import { moveStock, onHand } from "@/modules/inventory/service";
import { addExpense, createProject, deleteProject, invoiceProject, logTime, projectFromQuote, projectSummary, setProjectStatus, startTimer, stopTimer, unbilled } from "@/modules/projects/service";
import { createInvoiceFromShipment, shipOrderInFull, voidInvoice } from "@/modules/shipping/service";
import { createQuote } from "@/modules/sales/service";
import { BUSINESS_TYPE_IDS, SHOP_MODES, SHOP_TYPES, isShopType, labelsFor, modesForType, modesOf, typeLabel, type BusinessType } from "@/lib/modes";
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
  it("starts every kind of shop with making and stock, and keeps the older trades' menus", () => {
    const hrefs = (t: BusinessType) => navFor(modesForType(t)).flatMap((g) => g.items.map((i) => i.href));
    for (const t of SHOP_TYPES) {
      expect(modesForType(t.id)).toEqual(SHOP_MODES);
      const h = hrefs(t.id);
      for (const screen of ["/work-orders", "/schedule", "/shop-floor", "/quality", "/purchasing/shortages", "/inventory", "/shipments", "/maintenance"]) expect(h).toContain(screen);
      for (const screen of ["/projects", "/time", "/sales", "/orders/backorders"]) expect(h).not.toContain(screen);
    }
    expect(hrefs("services")).toContain("/projects");
    expect(hrefs("services")).toContain("/time");
    expect(hrefs("services")).not.toContain("/work-orders");
    expect(hrefs("services")).not.toContain("/inventory");
    expect(hrefs("wholesaler")).toContain("/inventory");
    expect(hrefs("wholesaler")).toContain("/orders/backorders");
    expect(hrefs("wholesaler")).not.toContain("/shop-floor");
    // The same screen is never listed twice, and core screens are always there.
    for (const t of BUSINESS_TYPE_IDS) {
      const h = hrefs(t);
      expect(new Set(h).size).toBe(h.length);
      for (const core of ["/", "/customers", "/quotes", "/vendors", "/purchasing", "/invoices", "/bills", "/books", "/people", "/settings"]) expect(h).toContain(core);
    }
    expect(hiddenByModes("/work-orders/abc", modesForType("services"))).toBe(true);
    expect(hiddenByModes("/projects/abc", modesForType("services"))).toBe(false);
    expect(hiddenByModes("/items/abc", modesForType("services"))).toBe(false);
    expect(hiddenByModes("/projects", SHOP_MODES)).toBe(true);
    // A company from before modes existed behaves as a shop; a part that no longer exists is ignored.
    expect(modesOf({})).toEqual({ make: true, stock: true, serve: false, sellOnline: false });
    expect(modesOf({ modes: { make: false, stock: true, retail: true } as never })).toEqual({ make: false, stock: true, serve: false, sellOnline: false });
    expect(isShopType("machining")).toBe(true);
    expect(isShopType("cafe")).toBe(false);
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

describe("no work orders", () => {
  it("ships something made from a recipe by using up the recipe", async () => {
    // A company that runs no work orders: a gift basket is put together when it ships.
    const part = async (sku: string, cost: number, onHandQty: number) => {
      const [it] = await db.insert(items).values({ orgId: actor.orgId, sku, name: sku, type: "buy", uom: "ea", standardCost: cost }).returning();
      await moveStock(db, { orgId: actor.orgId, userId: actor.userId, itemId: it.id, locationId: id.loc, qty: onHandQty, unitCost: cost, type: "receipt", refType: "opening", date: D, glEvent: "inventory.opening" });
      return it.id;
    };
    const jar = await part("JAR", 1.25, 100);
    const box = await part("BOX", 0.5, 50);
    const [basket] = await db.insert(items).values({ orgId: actor.orgId, sku: "BASKET", name: "Gift basket", type: "make", uom: "ea", salesPrice: 12 }).returning();
    const [rev] = await db.insert(bomRevisions).values({ orgId: actor.orgId, itemId: basket.id, rev: "A", status: "active" }).returning();
    await db.insert(bomLines).values([
      { orgId: actor.orgId, bomRevisionId: rev.id, componentItemId: jar, qty: 3, position: 10 },
      { orgId: actor.orgId, bomRevisionId: rev.id, componentItemId: box, qty: 1, position: 20 },
    ]);
    const [org] = await db.select().from(orgs).where(eq(orgs.id, actor.orgId));
    await db.update(orgs).set({ settings: { ...org.settings, modes: { make: false, stock: true } } }).where(eq(orgs.id, actor.orgId));
    const order = await createOrder(db, actor, { customerId: id.cust, orderDate: D, promisedDate: D, lines: [{ itemId: basket.id, qty: 10 }] });
    await confirmOrder(db, actor, order.id, { overrideCredit: true });
    // Nothing is "short": there is no shelf of baskets to run out of.
    expect((await backorders(db, actor.orgId, D)).lines.map((l) => l.sku)).not.toContain("BASKET");
    const invBefore = await balanceOfSubtype(db, actor.orgId, "inventory");
    const sh = await shipOrderInFull(db, actor, order.id, id.loc, { shippedAt: new Date(`${D}T09:00:00`) });
    expect(await onHand(db, actor.orgId, basket.id)).toBe(0);
    expect(await onHand(db, actor.orgId, jar)).toBe(100 - 30);
    expect(await onHand(db, actor.orgId, box)).toBe(50 - 10);
    expect(await balanceOfSubtype(db, actor.orgId, "inventory")).toBe(invBefore - 10 * (3 * 1.25 + 0.5));
    const inv = await createInvoiceFromShipment(db, actor, { shipmentId: sh.id, issueDate: D, taxRatePct: 8 });
    expect(Number(inv.subtotal)).toBe(120);
    expect(await balanced()).toBe(true);
    // A shop, by contrast, ships the finished item itself and refuses when there is none.
    await db.update(orgs).set({ settings: org.settings }).where(eq(orgs.id, actor.orgId));
    const again = await createOrder(db, actor, { customerId: id.cust, orderDate: D, promisedDate: D, lines: [{ itemId: basket.id, qty: 1 }] });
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
  it("shows each company only the help and the walkthrough that fit it", () => {
    const slugs = (t: BusinessType) => helpFor(modesForType(t), t).map((e) => e.slug);
    expect(slugs("machining")).toContain("work-order");
    expect(slugs("machining")).toContain("shop-floor");
    expect(slugs("machining")).toContain("inspection");
    expect(slugs("machining")).not.toContain("project");
    expect(slugs("services")).toContain("project-invoice");
    expect(slugs("services")).not.toContain("stock");
    expect(slugs("wholesaler")).toContain("backorders");
    expect(slugs("wholesaler")).not.toContain("shop-floor");
    // One walkthrough each, never another trade's: job shops follow the job shop's, assemblers the factory's.
    for (const t of BUSINESS_TYPE_IDS) {
      const steps = slugs(t).filter((x) => x.startsWith("walkthrough-"));
      const path = pathFor(t).id;
      expect(steps.length).toBe(pathFor(t).steps.length);
      expect(steps.every((x) => x.startsWith(`walkthrough-${path}-`))).toBe(true);
    }
    for (const t of SHOP_TYPES) expect(pathFor(t.id).id).toBe(t.id === "assembly" ? "make" : "jobshop");
    // A how-to question is answered from the company's own entries.
    const shop = helpFor(SHOP_MODES, "machining");
    expect(searchHelp("clock in on the shop floor", 3, shop)[0].slug).toBe("shop-floor");
    expect(searchHelp("invoice a project", 3, helpFor(modesForType("services"), "services"))[0].slug).toBe("project-invoice");
    expect(searchHelp("invoice a project", 3, shop).map((e) => e.slug)).not.toContain("project-invoice");
  });

  it("has a guide for each kind of shop, and every screen it names is in a shop's menu", () => {
    expect(GUIDES.map((g) => g.slug)).toEqual(["job-shops", "contract-manufacturing"]);
    const path = pathFor("manufacturer");
    expect(path.steps.length).toBeGreaterThanOrEqual(9);
    for (const g of GUIDES) {
      for (const s of [...g.screens, ...path.steps.map((x) => x.where)]) expect(`${g.slug} ${s.href} ${hiddenByModes(s.href, SHOP_MODES)}`).toBe(`${g.slug} ${s.href} false`);
      if (g.sample) expect(pathFor(g.sample.type).sample).toBe(g.sample.name);
    }
    // Every kind of shop has a public guide, and Find yours sends each row to it.
    for (const t of SHOP_TYPES) expect(GUIDES).toContain(guideFor(t.id));
    for (const r of FIND_YOURS) {
      expect(isShopType(r.pick)).toBe(true);
      expect(guideFor(r.pick).slug).toBe(r.guide);
    }
    expect(PATHS.map((p) => p.id)).toEqual(["make", "jobshop"]);
    for (const p of PATHS) for (const s of p.steps) expect(`${p.id} ${s.where.href} ${hiddenByModes(s.where.href, SHOP_MODES)}`).toBe(`${p.id} ${s.where.href} false`);
  });

  it("names things the way the trade does", () => {
    expect(labelsFor(SHOP_MODES).bom).toBe("Bill of materials");
    expect(labelsFor(modesForType("wholesaler")).bom).toBe("Recipe");
    expect(typeLabel("make", modesForType("wholesaler"))).toBe("made here");
    expect(typeLabel("make", SHOP_MODES)).toBe("make");
    expect(labelsFor(modesForType("services")).employees).toBe("People");
  });
});
