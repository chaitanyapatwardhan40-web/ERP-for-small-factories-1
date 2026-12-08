/**
 * The front line in the sample companies: a PIN for everyone, a second place
 * to keep stock at the wholesaler, and eight weeks of cycle counts where
 * stock is kept, so the count screens and the accuracy trend on Today have
 * something to show. Runs after the companies are built. Deterministic, with
 * its own sequence, so it never changes the data made before it.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { countLines, countSessions, employees, inventoryTransactions, items, locations, orgs } from "./schema";
import { hashPin } from "@/modules/frontline/service";
import { SAMPLE_PINS } from "@/modules/frontline/samples";
import { abcClasses, createCountSession, enterCount, postCount } from "@/modules/counts/service";
import { transferStock } from "@/modules/inventory/service";
import { addDays, round4, today } from "@/lib/money";
import type { DemoUsers } from "./seed-more";

let seed = 23;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const at = (iso: string, hour: number) => new Date(`${iso}T${String(hour).padStart(2, "0")}:00:00`);

export async function seedFrontLine(db: DbOrTx, u: DemoUsers) {
  const companies = await db.select().from(orgs).orderBy(asc(orgs.createdAt));
  for (const org of companies) {
    // Everyone gets their sample PIN; the PIN pad lists them in a sample company.
    const people = await db.select().from(employees).where(eq(employees.orgId, org.id));
    for (const e of people) {
      const pin = SAMPLE_PINS[e.name];
      if (pin)
        await db
          .update(employees)
          .set({ pinHash: hashPin(org.id, pin) })
          .where(eq(employees.id, e.id));
    }
    const type = org.settings.businessType;
    if (type !== "manufacturer" && type !== "wholesaler") continue;
    const actor = { orgId: org.id, userId: u.owner.id };
    if (type === "wholesaler") await overflowShelf(db, actor);
    const counters = people.filter((e) => (type === "manufacturer" ? ["Jess Taylor", "Grace Kim"] : ["Andre Wilkins", "Pat Nguyen"]).includes(e.name)).map((e) => e.id);
    await countHistory(db, actor, counters);
  }
}

/** The wholesaler keeps its bulky stock on a mezzanine as well as on the main floor. */
async function overflowShelf(db: DbOrTx, actor: { orgId: string; userId: string }) {
  const [main] = await db
    .select()
    .from(locations)
    .where(and(eq(locations.orgId, actor.orgId), eq(locations.code, "MAIN")));
  const [mezz] = await db.insert(locations).values({ orgId: actor.orgId, code: "MEZZ", name: "Mezzanine overflow", type: "stock" }).returning();
  const stocked = await db
    .select({ itemId: inventoryTransactions.itemId, sku: items.sku, qty: sql<number>`sum(${inventoryTransactions.qty})`.mapWith(Number) })
    .from(inventoryTransactions)
    .innerJoin(items, eq(items.id, inventoryTransactions.itemId))
    .where(and(eq(inventoryTransactions.orgId, actor.orgId), eq(inventoryTransactions.locationId, main.id), sql`${inventoryTransactions.lotNumber} is null`))
    .groupBy(inventoryTransactions.itemId, items.sku)
    .having(sql`sum(${inventoryTransactions.qty}) >= 40`)
    .orderBy(asc(items.sku));
  // A third of the deepest stock goes up: what is picked every day stays on the floor.
  for (const s of stocked.filter((_, i) => i % 3 === 0)) {
    const qty = Math.floor(s.qty / 3);
    if (qty > 0) await transferStock(db, { orgId: actor.orgId, userId: actor.userId, itemId: s.itemId, fromLocationId: main.id, toLocationId: mezz.id, qty, memo: "Overflow to the mezzanine" });
  }
}

/**
 * Eight weekly counts, a handful of products each, the A products most
 * often; fewer misses as the weeks go by. Then one sheet counted yesterday
 * waiting for review, and today's sheet of what is due, open for a tablet.
 */
async function countHistory(db: DbOrTx, actor: { orgId: string; userId: string }, counters: string[]) {
  const classes = await abcClasses(db, actor.orgId);
  const held = await db
    .selectDistinct({ itemId: inventoryTransactions.itemId, sku: items.sku })
    .from(inventoryTransactions)
    .innerJoin(items, eq(items.id, inventoryTransactions.itemId))
    .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
    // Parts and sub-assemblies on open shelves; finished kits are kept by lot and counted when they ship.
    .where(and(eq(inventoryTransactions.orgId, actor.orgId), eq(items.trackLots, false), eq(locations.type, "stock")))
    .orderBy(asc(items.sku));
  const byClass = (c: string) => held.filter((h) => (classes.get(h.itemId) ?? "C") === c).map((h) => h.itemId);
  const often = [...byClass("A"), ...byClass("B")];
  const rest = byClass("C");
  if (!often.length && !rest.length) return;
  const t = today();
  const weeks = [53, 46, 39, 32, 25, 18, 11, 4];
  let oi = 0;
  let ri = 0;
  for (const [w, daysAgo] of weeks.entries()) {
    const day = addDays(t, -daysAgo);
    // Three of the fast movers and two slow ones a week, round and round.
    const ids = [
      ...new Set([
        ...Array.from({ length: Math.min(3, often.length) }, () => often[oi++ % often.length]),
        ...Array.from({ length: Math.min(often.length ? 2 : 5, rest.length) }, () => rest[ri++ % rest.length]),
      ]),
    ];
    // Early on about one line in four is off; by the last weeks about one in twenty.
    const miss = 0.26 - (0.21 * w) / (weeks.length - 1);
    await countSheet(db, actor, { ids, label: "Weekly count", day, counter: counters[w % Math.max(1, counters.length)] ?? null, miss, post: true });
  }
  // Counted yesterday, two lines off: for the office to review.
  const review = [...new Set([...rest.slice(ri % Math.max(1, rest.length)).slice(0, 4), ...often.slice(oi % Math.max(1, often.length)).slice(0, 2)])];
  if (review.length) await countSheet(db, actor, { ids: review, label: "Slow movers", day: addDays(t, -1), counter: counters[0] ?? null, miss: 0, forceOff: 2, post: false });
  // Today's sheet of what is due, for a tablet.
  await createCountSession(db, actor, { kind: "due", blind: true, notes: "Shelf by shelf, top to bottom.", at: at(t, 7) }).catch(() => null);
}

async function countSheet(
  db: DbOrTx,
  actor: { orgId: string; userId: string },
  o: { ids: string[]; label: string; day: string; counter: string | null; miss: number; forceOff?: number; post: boolean },
) {
  if (!o.ids.length) return;
  const s = await createCountSession(db, actor, { kind: "items", itemIds: o.ids, label: o.label, blind: true, at: at(o.day, 7) });
  const lines = await db.select().from(countLines).where(eq(countLines.sessionId, s.id)).orderBy(asc(countLines.createdAt));
  // How many lines are off is set by the week; which ones is chance.
  const offCount = o.forceOff ?? Math.round(lines.length * o.miss);
  const off = new Set(
    lines
      .map((l) => ({ id: l.id, r: rnd() }))
      .sort((x, y) => x.r - y.r)
      .slice(0, offCount)
      .map((x) => x.id),
  );
  for (const [i, l] of lines.entries()) {
    const [row] = await db
      .select({ q: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
      .from(inventoryTransactions)
      .where(
        and(
          eq(inventoryTransactions.orgId, actor.orgId),
          eq(inventoryTransactions.itemId, l.itemId),
          eq(inventoryTransactions.locationId, l.locationId),
          l.lotNumber ? eq(inventoryTransactions.lotNumber, l.lotNumber) : sql`${inventoryTransactions.lotNumber} is null`,
        ),
      );
    const book = Math.max(0, round4(row?.q ?? 0));
    let counted = book;
    if (off.has(l.id)) {
      // Mostly short (something used and not issued), now and then a few found; outside any class's tolerance.
      const by = Math.max(1, Math.round(book * (0.06 + rnd() * 0.08)));
      counted = rnd() < 0.75 && book >= by ? book - by : book + by;
    }
    await enterCount(db, actor, { lineId: l.id, countedQty: counted, employeeId: o.counter, at: at(o.day, 9 + Math.floor(i / 4)) });
  }
  if (!o.post) return;
  const posted = at(o.day, 14);
  await postCount(db, actor, s.id, { at: posted });
  // The adjustments belong to the day of the count, not the day the samples were built.
  await db
    .update(inventoryTransactions)
    .set({ postedAt: posted })
    .where(and(eq(inventoryTransactions.refType, "count"), eq(inventoryTransactions.refId, s.id)));
  await db.update(countSessions).set({ updatedAt: posted }).where(eq(countSessions.id, s.id));
}
