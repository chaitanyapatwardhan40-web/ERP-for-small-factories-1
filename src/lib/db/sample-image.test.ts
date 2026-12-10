import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { customers, memberships, orgs, salesOrders, users } from "@/lib/db/schema";
import { addDays, today } from "@/lib/money";
import { createOrg, registerUser } from "@/modules/platform/service";
import { createPracticeOrg } from "@/modules/platform/clone";
import { keepSamplesFresh, putBackSamples, readImage, samplesDue, tableOrder, type Image } from "./sample-image";

/**
 * A shared demo database gets the sample companies from the bundled image:
 * in bulk on an empty database, put back every night without touching other
 * companies, and moved forward a day when the date changes.
 */
let image: Image;
const rows = <R>(res: unknown) => (res as { rows: R[] }).rows;
const count = async (db: Db, table: string) => rows<{ n: number }>(await db.execute(sql.raw(`select count(*)::int as n from "${table}"`)))[0].n;

async function loaded(): Promise<Db> {
  const db = await createTestDb();
  await db.transaction((tx) => putBackSamples(tx, image));
  return db;
}

beforeAll(async () => {
  image = await readImage();
}, 120_000);

describe("sample companies on a shared database", () => {
  it("copies every row of the image into an empty database, dated today", async () => {
    const db = await loaded();
    for (const t of tableOrder()) expect(await count(db, t.name), t.name).toBe(image.rows.get(t.name)!.length);
    const companies = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs);
    expect(companies.map((c) => c.name).sort()).toEqual(["Brightline Electric", "Northline Kitting & Assembly", "Tidewater Restaurant Supply"]);
    for (const c of companies) {
      expect(c.settings.demoBuiltOn).toBe(today());
      expect(c.settings.demoResetOn).toBe(today());
    }
  }, 120_000);

  it("puts the samples back as built and leaves other people's companies alone", async () => {
    const db = await loaded();
    const [northline] = await db.select().from(orgs).where(eq(orgs.name, "Northline Kitting & Assembly"));
    const [owner] = await db.select().from(users).where(eq(users.email, "owner@kitwise.demo"));
    const [helix] = await db.select().from(customers).where(and(eq(customers.orgId, northline.id), eq(customers.name, "Helix Medical Devices")));

    // What a day of visitors leaves behind.
    await db.update(customers).set({ name: "Helix (renamed by a visitor)" }).where(eq(customers.id, helix.id));
    await db.insert(customers).values({ orgId: northline.id, code: "C-VISIT", name: "Visitor test customer", termsDays: 30 });
    const practice = await createPracticeOrg(db, { orgId: northline.id, userId: owner.id });
    await db.update(users).set({ passwordHash: "changed" }).where(eq(users.id, owner.id));
    const extra = await createOrg(db, { name: "Owner's extra company", ownerUserId: owner.id });
    const stranger = await registerUser(db, { email: "trial@example.com", name: "Trial Person", password: "trial-password" });
    const trial = await createOrg(db, { name: "Trial Co", ownerUserId: stranger.id });
    await db.insert(customers).values({ orgId: trial.id, code: "C-001", name: "Trial customer", termsDays: 30 });
    const mixed = await createOrg(db, { name: "Shared with the demo owner", ownerUserId: stranger.id });
    await db.insert(memberships).values({ orgId: mixed.id, userId: owner.id, role: "office" });
    // A sample an older image had and this one does not (the café), with the demo people in it.
    const [retired] = await db.insert(orgs).values({ name: "Second Street Coffee", slug: "second-street-coffee", settings: { demoBuiltOn: today(), businessType: "cafe" } as never }).returning();
    const demoPeople = await db.select({ id: users.id }).from(users).where(sql`${users.email} like '%@kitwise.demo'`);
    await db.insert(memberships).values(demoPeople.map((u) => ({ orgId: retired.id, userId: u.id, role: "owner" as const })));

    const result = await db.transaction((tx) => putBackSamples(tx, image));
    expect(result.companies).toBe(3);
    expect(await db.select().from(orgs).where(eq(orgs.id, retired.id))).toHaveLength(0);

    const [back] = await db.select().from(customers).where(eq(customers.id, helix.id));
    expect(back.name).toBe("Helix Medical Devices");
    expect(await db.select().from(customers).where(eq(customers.code, "C-VISIT"))).toHaveLength(0);
    expect(await db.select().from(orgs).where(eq(orgs.id, practice.id))).toHaveLength(0);
    expect(await db.select().from(orgs).where(eq(orgs.id, extra.id))).toHaveLength(0);
    const [ownerAfter] = await db.select().from(users).where(eq(users.email, "owner@kitwise.demo"));
    expect(ownerAfter.id).toBe(owner.id);
    expect(ownerAfter.passwordHash).toBe(owner.passwordHash);
    // Someone else's companies stay, with their records; the demo owner just leaves the shared one.
    expect(await db.select().from(customers).where(eq(customers.orgId, trial.id))).toHaveLength(1);
    expect(await db.select().from(orgs).where(eq(orgs.id, mixed.id))).toHaveLength(1);
    expect(await db.select().from(memberships).where(and(eq(memberships.orgId, mixed.id), eq(memberships.userId, owner.id)))).toHaveLength(0);
    for (const t of tableOrder().filter((x) => x.scoped)) {
      const samples = rows<{ n: number }>(await db.execute(sql.raw(`select count(*)::int as n from "${t.name}" where org_id in (select id from orgs where settings->>'demoBuiltOn' is not null)`)))[0].n;
      expect(samples, t.name).toBe(image.rows.get(t.name)!.length);
    }
  }, 180_000);

  it("takes a rebuilt image with new ids and keeps the demo people and their sessions' companies", async () => {
    const db = await loaded();
    const [owner] = await db.select().from(users).where(eq(users.email, "owner@kitwise.demo"));
    // A rebuilt image: the same companies under new ids throughout.
    const ids = new Map<string, string>();
    for (const list of image.rows.values()) for (const r of list) if (typeof r.id === "string") ids.set(r.id, randomUUID());
    const swap = (v: unknown): unknown =>
      typeof v === "string" ? (ids.get(v) ?? v) : Array.isArray(v) ? v.map(swap) : v && typeof v === "object" && !(v instanceof Date) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v;
    const rebuilt: Image = { asOf: image.asOf, rows: new Map([...image.rows].map(([k, list]) => [k, list.map((r) => swap(r) as Record<string, unknown>)])) };

    await db.transaction((tx) => putBackSamples(tx, rebuilt));
    const samples = await db.select({ id: orgs.id }).from(orgs).where(sql`${orgs.settings}->>'demoBuiltOn' is not null`);
    expect(samples).toHaveLength(3);
    expect(samples.every((o) => rebuilt.rows.get("orgs")!.some((r) => r.id === o.id))).toBe(true);
    const [ownerAfter] = await db.select().from(users).where(eq(users.email, "owner@kitwise.demo"));
    expect(ownerAfter.id).toBe(owner.id);
    expect(await db.select().from(memberships).where(eq(memberships.userId, owner.id))).toHaveLength(3);
    expect(await count(db, "customers")).toBe(image.rows.get("customers")!.length);
  }, 180_000);

  it("knows when to roll forward and when to put back", () => {
    const day = today();
    const at = (h: number) => new Date(2026, 0, 1, h);
    const sample = (built: string, reset?: string) => ({ id: randomUUID(), settings: { demoBuiltOn: built, demoResetOn: reset } });
    expect(samplesDue([], at(9))).toBeNull();
    expect(samplesDue([sample(day, day)], at(9))).toBeNull();
    expect(samplesDue([sample(addDays(day, -1), day)], at(3))).toBe("roll");
    expect(samplesDue([sample(day, addDays(day, -1))], at(3))).toBeNull();
    expect(samplesDue([sample(day, addDays(day, -1))], at(7))).toBe("put-back");
    expect(samplesDue([sample(day, addDays(day, -2))], at(1))).toBe("put-back");
    expect(samplesDue([sample(day)], at(1))).toBe("put-back");
    // A practice copy follows the calendar but is never what triggers a put-back.
    expect(samplesDue([{ id: randomUUID(), settings: { demoBuiltOn: addDays(day, -1), practiceOf: randomUUID() } }], at(9))).toBe("roll");
    // A newer image on the server is put back at once, whatever the hour.
    const current = { id: randomUUID(), settings: { demoBuiltOn: day, demoResetOn: day, demoImage: "aaaaaaaaaaaa" } };
    expect(samplesDue([current], at(3), "aaaaaaaaaaaa")).toBeNull();
    expect(samplesDue([current], at(3), "bbbbbbbbbbbb")).toBe("put-back");
    expect(samplesDue([current], at(3), null)).toBeNull();
  });

  it("moves only the sample companies forward when the date changes", async () => {
    const db = await loaded();
    const stranger = await registerUser(db, { email: "trial2@example.com", name: "Trial Person", password: "trial-password" });
    const trial = await createOrg(db, { name: "Trial Co", ownerUserId: stranger.id });
    const [cust] = await db.insert(customers).values({ orgId: trial.id, code: "C-001", name: "Trial customer", termsDays: 30 }).returning();
    await db.insert(salesOrders).values({ orgId: trial.id, number: "SO-00001", customerId: cust.id, orderDate: "2026-01-10", status: "confirmed" });
    // The samples were last moved yesterday; the night's put-back already happened today.
    await db.execute(sql`update orgs set settings = settings || jsonb_build_object('demoBuiltOn', ${addDays(today(), -1)}::text, 'demoResetOn', ${today()}::text) where settings->>'demoBuiltOn' is not null`);
    const [before] = await db.select().from(salesOrders).where(sql`${salesOrders.orgId} <> ${trial.id}`).limit(1);

    expect(await keepSamplesFresh(db)).toBe("roll");
    const [after] = await db.select().from(salesOrders).where(eq(salesOrders.id, before.id));
    expect(after.orderDate).toBe(addDays(before.orderDate, 1));
    const [theirs] = await db.select().from(salesOrders).where(eq(salesOrders.orgId, trial.id));
    expect(theirs.orderDate).toBe("2026-01-10");
    const stamps = await db.select({ settings: orgs.settings }).from(orgs).where(sql`${orgs.settings}->>'demoBuiltOn' is not null`);
    expect(stamps.every((s) => s.settings.demoBuiltOn === today())).toBe(true);
    expect(await keepSamplesFresh(db)).toBeNull();
  }, 120_000);
});
