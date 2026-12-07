import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { customers, invoices, items, orgs, quotes, salesOrders, users, vendorItems, vendors } from "@/lib/db/schema";
import { seedDemo } from "@/lib/db/seed";
import { balanceOfSubtype } from "@/modules/books/service";
import { onHand } from "@/modules/inventory/service";
import { findSimilarItems, findSimilarParties, mergeRecords, referenceCounts } from "@/modules/parties/dedupe";
import { normalizeName, similarity } from "@/lib/similar";
import { cloneOrder, createPracticeOrg, practiceFor, resetPracticeOrg } from "./clone";

/**
 * Day one: duplicates are caught before they exist, two records can be merged
 * without losing a document, and a company can be copied into a practice
 * workspace table by table.
 */
let db: Db;
let make = "";
let userId = "";
const rows = <R>(res: unknown) => (res as { rows: R[] }).rows;

beforeAll(async () => {
  db = await createTestDb();
  await seedDemo(db);
  const byType = rows<{ id: string; t: string }>(await db.execute(sql`select id, settings->>'businessType' t from orgs`));
  make = byType.find((o) => o.t === "manufacturer")!.id;
  const [u] = await db.select({ id: users.id }).from(users).limit(1);
  userId = u.id;
}, 600_000);

describe("duplicates", () => {
  it("sees through punctuation, case and company suffixes", () => {
    expect(normalizeName("Helix Medical Devices, Inc.")).toBe("helix medical devices");
    expect(similarity("Helix Medical Devices, Inc.", "HELIX MEDICAL DEVICES")).toBe(1);
    expect(similarity("Helix Medical Devices", "Helix Medical Device Co")).toBeGreaterThan(0.85);
    expect(similarity("Helix Medical Devices", "Greenfield Robotics")).toBeLessThan(0.4);
  });

  it("warns about a customer that is already there, by name, email or address", async () => {
    const [helix] = await db.select().from(customers).where(and(eq(customers.orgId, make), eq(customers.name, "Helix Medical Devices")));
    expect(helix).toBeTruthy();
    const byName = await findSimilarParties(db, make, "customer", { name: "HELIX MEDICAL DEVICES INC" });
    expect(byName[0]?.id).toBe(helix.id);
    const byEmail = await findSimilarParties(db, make, "customer", { name: "Someone else", email: helix.email?.toUpperCase() });
    expect(byEmail[0]?.id).toBe(helix.id);
    expect(byEmail[0]?.reason).toContain("same email");
    const byAddress = await findSimilarParties(db, make, "customer", { name: "New co", line1: helix.billingAddress?.line1, postalCode: helix.billingAddress?.postalCode });
    expect(byAddress[0]?.id).toBe(helix.id);
    const none = await findSimilarParties(db, make, "customer", { name: "Totally Different Ltd", email: "x@nowhere.test" });
    expect(none).toHaveLength(0);
  });

  it("warns about an item whose SKU is the same written differently", async () => {
    const [kit] = await db.select().from(items).where(and(eq(items.orgId, make), eq(items.sku, "KIT-SENSOR-SET")));
    expect(kit).toBeTruthy();
    const m = await findSimilarItems(db, make, { sku: "kit sensor set", name: "something" });
    expect(m[0]?.id).toBe(kit.id);
  });
});

describe("merge", () => {
  it("moves every document from one customer to another and drops the duplicate", async () => {
    const [helix] = await db.select().from(customers).where(and(eq(customers.orgId, make), eq(customers.name, "Helix Medical Devices")));
    const [dup] = await db.insert(customers).values({ orgId: make, code: "C-DUP", name: "Helix Medical Devices Inc", email: "ap@helix.test" }).returning();
    const [q] = await db.insert(quotes).values({ orgId: make, number: "Q-DUP-1", customerId: dup.id, quoteDate: "2026-01-01", status: "sent", subtotal: 100 }).returning();
    const before = await db.select().from(quotes).where(eq(quotes.customerId, helix.id));
    const refs = await referenceCounts(db, make, "customer", dup.id);
    expect(refs.find((r) => r.table === "quotes")?.count).toBe(1);
    const res = await mergeRecords(db, { orgId: make, userId }, "customer", helix.id, dup.id);
    expect(res.moved.quotes).toBe(1);
    const after = await db.select().from(quotes).where(eq(quotes.customerId, helix.id));
    expect(after.length).toBe(before.length + 1);
    expect(after.some((x) => x.id === q.id)).toBe(true);
    expect(await db.select().from(customers).where(eq(customers.id, dup.id))).toHaveLength(0);
  });

  it("merges two items, keeping stock and prices and dropping the colliding vendor price", async () => {
    const [plate] = await db.select().from(items).where(and(eq(items.orgId, make), eq(items.type, "buy"))).limit(1);
    const [vendor] = await db.select().from(vendors).where(eq(vendors.orgId, make)).limit(1);
    const [dup] = await db.insert(items).values({ orgId: make, sku: `${plate.sku}-OLD`, name: plate.name, type: "buy", uom: "ea", standardCost: 1 }).returning();
    await db.insert(vendorItems).values({ orgId: make, vendorId: vendor.id, itemId: dup.id, lastCost: 9 }).onConflictDoNothing();
    await db.insert(vendorItems).values({ orgId: make, vendorId: vendor.id, itemId: plate.id, lastCost: 8 }).onConflictDoNothing();
    const stockBefore = await onHand(db, make, plate.id);
    await mergeRecords(db, { orgId: make, userId }, "item", plate.id, dup.id);
    expect(await onHand(db, make, plate.id)).toBe(stockBefore);
    const prices = await db.select().from(vendorItems).where(and(eq(vendorItems.vendorId, vendor.id), eq(vendorItems.itemId, plate.id)));
    expect(prices).toHaveLength(1);
    expect(await db.select().from(items).where(eq(items.id, dup.id))).toHaveLength(0);
  });
});

describe("practice workspace", () => {
  it("orders the tables so parents come first", () => {
    const names = cloneOrder().map((t) => t.name);
    expect(names.indexOf("customers")).toBeLessThan(names.indexOf("quotes"));
    expect(names.indexOf("quotes")).toBeLessThan(names.indexOf("sales_orders"));
    expect(names.indexOf("sales_orders")).toBeLessThan(names.indexOf("sales_order_lines"));
    expect(names.indexOf("invoices")).toBeLessThan(names.indexOf("time_entries"));
    expect(names).not.toContain("audit_log");
  });

  it("copies the factory, books and all, and resets it after a change", async () => {
    const { id, created } = await createPracticeOrg(db, { orgId: make, userId });
    expect(created).toBe(true);
    const [p] = await db.select().from(orgs).where(eq(orgs.id, id));
    expect(p.settings.practiceOf).toBe(make);
    expect(p.name).toContain("(practice)");
    const count = async (orgId: string) => ({
      customers: (await db.select().from(customers).where(eq(customers.orgId, orgId))).length,
      orders: (await db.select().from(salesOrders).where(eq(salesOrders.orgId, orgId))).length,
      invoices: (await db.select().from(invoices).where(eq(invoices.orgId, orgId))).length,
      items: (await db.select().from(items).where(eq(items.orgId, orgId))).length,
    });
    expect(await count(id)).toEqual(await count(make));
    expect(await balanceOfSubtype(db, id, "cash")).toBeCloseTo(await balanceOfSubtype(db, make, "cash"), 2);
    const [tb] = rows<{ d: number; c: number }>(await db.execute(sql`select coalesce(sum(debit),0)::float d, coalesce(sum(credit),0)::float c from journal_lines where org_id = ${id}`));
    expect(Math.abs(tb.d - tb.c)).toBeLessThan(0.005);
    // Nothing in the copy points back at the original.
    const [cross] = rows<{ n: number }>(await db.execute(sql`select count(*)::int n from sales_orders o join customers c on c.id = o.customer_id where o.org_id = ${id} and c.org_id <> ${id}`));
    expect(cross.n).toBe(0);
    expect((await practiceFor(db, make))?.id).toBe(id);

    await db.insert(customers).values({ orgId: id, code: "C-PRACTICE", name: "Practice Customer" });
    expect((await count(id)).customers).toBe((await count(make)).customers + 1);
    await resetPracticeOrg(db, { orgId: make, userId }, id);
    expect(await count(id)).toEqual(await count(make));
    expect((await createPracticeOrg(db, { orgId: make, userId })).created).toBe(false);
  }, 300_000);
});
