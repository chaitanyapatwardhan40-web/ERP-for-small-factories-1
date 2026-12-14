import { and, asc, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { countLines, countSessions, employees, inventoryTransactions, items, locations, type CountLineStatus } from "@/lib/db/schema";
import { nextNumber } from "@/lib/numbering";
import { audit } from "@/lib/audit";
import { addDays, round4, today } from "@/lib/money";
import { moveStock, onHand } from "@/modules/inventory/service";

/**
 * Cycle counting: a sheet of item and location lines, counted blind on a
 * tablet, reviewed in the office and posted as adjustments. Each line keeps
 * the book quantity at the moment it was counted, so stock that moves while
 * the sheet is out does not show up as a variance.
 */
export class CountError extends Error {}
type Actor = { orgId: string; userId: string };

export type AbcClass = "A" | "B" | "C";
/** How often each class is counted. */
export const COUNT_EVERY_DAYS: Record<AbcClass, number> = { A: 30, B: 90, C: 180 };
/** How far off a count may be and still count as right: A exactly, B within 2%, C within 5%. */
export const TOLERANCE: Record<AbcClass, number> = { A: 0, B: 0.02, C: 0.05 };
/** The most lines a sheet of what is due carries, so one person finishes it in one go. */
export const DUE_SHEET_LINES = 25;

const USE_TYPES = ["issue", "ship"] as const;

/**
 * A, B and C by what each item was worth in use over the last year: the items
 * making up the first 80% of usage value are A, the next 15% B, the rest C.
 * Items with nothing used are C.
 */
export async function abcClasses(db: DbOrTx, orgId: string, asOf: string = today()): Promise<Map<string, AbcClass>> {
  const usage = await db
    .select({
      itemId: inventoryTransactions.itemId,
      value: sql<number>`coalesce(sum(abs(${inventoryTransactions.qty} * ${inventoryTransactions.unitCost})), 0)`.mapWith(Number),
    })
    .from(inventoryTransactions)
    .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.type, [...USE_TYPES]), gte(inventoryTransactions.postedAt, new Date(`${addDays(asOf, -365)}T00:00:00Z`))))
    .groupBy(inventoryTransactions.itemId);
  const all = await db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.orgId, orgId), eq(items.status, "active")));
  const total = usage.reduce((s, u) => s + u.value, 0);
  const out = new Map<string, AbcClass>(all.map((i) => [i.id, "C" as AbcClass]));
  let running = 0;
  for (const u of [...usage].sort((a, b) => b.value - a.value)) {
    if (!(u.value > 0) || total <= 0) break;
    const before = running / total;
    running += u.value;
    out.set(u.itemId, before < 0.8 ? "A" : before < 0.95 ? "B" : "C");
  }
  return out;
}

/** Whether a count is right within its class's tolerance. */
export function isRight(book: number, counted: number, cls: string | null | undefined): boolean {
  const tol = TOLERANCE[(cls as AbcClass) ?? "C"] ?? TOLERANCE.C;
  if (Math.abs(book) < 1e-9) return Math.abs(counted) < 1e-9;
  return Math.abs(counted - book) <= Math.abs(book) * tol + 1e-9;
}

/** Stock on hand by item, location and lot (only places with something on the shelf). */
async function stockPlaces(db: DbOrTx, orgId: string, filter: { locationId?: string | null; itemIds?: string[] }) {
  const conds = [eq(inventoryTransactions.orgId, orgId)];
  if (filter.locationId) conds.push(eq(inventoryTransactions.locationId, filter.locationId));
  if (filter.itemIds) {
    if (!filter.itemIds.length) return [];
    conds.push(inArray(inventoryTransactions.itemId, filter.itemIds));
  }
  return db
    .select({
      itemId: inventoryTransactions.itemId,
      locationId: inventoryTransactions.locationId,
      lotNumber: inventoryTransactions.lotNumber,
      qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number),
    })
    .from(inventoryTransactions)
    .innerJoin(items, eq(items.id, inventoryTransactions.itemId))
    .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
    .where(and(...conds, inArray(items.type, ["buy", "make"]), inArray(locations.type, ["stock", "staging", "shipping", "quarantine", "customer"])))
    .groupBy(inventoryTransactions.itemId, inventoryTransactions.locationId, inventoryTransactions.lotNumber)
    .having(sql`abs(sum(${inventoryTransactions.qty})) > 0.00001`);
}

/** When each item was last counted (posted counts only). */
export async function lastCounted(db: DbOrTx, orgId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ itemId: countLines.itemId, at: sql<string>`max(${countLines.countedAt})` })
    .from(countLines)
    .where(and(eq(countLines.orgId, orgId), eq(countLines.status, "posted")))
    .groupBy(countLines.itemId);
  return new Map(rows.filter((r) => r.at).map((r) => [r.itemId, String(r.at).slice(0, 10)]));
}

/** Items with stock whose class says they should have been counted by now, oldest first. */
export async function dueForCounting(db: DbOrTx, orgId: string, asOf: string = today()) {
  const [classes, last, places] = await Promise.all([abcClasses(db, orgId, asOf), lastCounted(db, orgId), stockPlaces(db, orgId, {})]);
  const withStock = [...new Set(places.map((p) => p.itemId))];
  const due = withStock
    .map((itemId) => {
      const cls = classes.get(itemId) ?? "C";
      const lastAt = last.get(itemId) ?? null;
      const dueOn = lastAt ? addDays(lastAt, COUNT_EVERY_DAYS[cls]) : null;
      return { itemId, cls, lastAt, dueOn };
    })
    .filter((d) => !d.dueOn || d.dueOn <= asOf)
    .sort((a, b) => (a.cls === b.cls ? (a.lastAt ?? "").localeCompare(b.lastAt ?? "") : a.cls.localeCompare(b.cls)));
  return due;
}

export type NewCount = { kind: "location"; locationId: string } | { kind: "class"; abcClass: AbcClass } | { kind: "due" } | { kind: "items"; itemIds: string[]; label?: string };

/** Start a count sheet: one line per item, location and lot with stock in scope. */
export async function createCountSession(db: DbOrTx, actor: Actor, input: NewCount & { blind?: boolean; notes?: string | null; at?: Date }) {
  const classes = await abcClasses(db, actor.orgId);
  let scope = "";
  let locationId: string | null = null;
  let abcClass: AbcClass | null = null;
  let places: Awaited<ReturnType<typeof stockPlaces>>;
  if (input.kind === "location") {
    const [loc] = await db
      .select()
      .from(locations)
      .where(and(eq(locations.id, input.locationId), eq(locations.orgId, actor.orgId)));
    if (!loc) throw new CountError("Location not found");
    locationId = loc.id;
    scope = `${loc.code} · ${loc.name}`;
    places = await stockPlaces(db, actor.orgId, { locationId: loc.id });
  } else if (input.kind === "class") {
    abcClass = input.abcClass;
    scope = `Class ${input.abcClass}`;
    const ids = [...classes.entries()].filter(([, c]) => c === input.abcClass).map(([id]) => id);
    places = await stockPlaces(db, actor.orgId, { itemIds: ids });
  } else if (input.kind === "due") {
    const due = await dueForCounting(db, actor.orgId);
    scope = "Due for counting";
    const ids: string[] = [];
    const all = await stockPlaces(db, actor.orgId, { itemIds: due.map((d) => d.itemId) });
    let n = 0;
    for (const d of due) {
      const here = all.filter((p) => p.itemId === d.itemId).length;
      if (n && n + here > DUE_SHEET_LINES) break;
      ids.push(d.itemId);
      n += here;
    }
    places = all.filter((p) => ids.includes(p.itemId));
  } else {
    if (!input.itemIds.length) throw new CountError("Pick something to count");
    scope = input.label ?? "Spot count";
    places = await stockPlaces(db, actor.orgId, { itemIds: input.itemIds });
    // A spot count of an item with nothing on the book still has a place to count: its default location.
    for (const id of input.itemIds) {
      if (places.some((p) => p.itemId === id)) continue;
      const [it] = await db.select({ loc: items.defaultLocationId }).from(items).where(eq(items.id, id));
      const loc = it?.loc ?? (await firstStockLocation(db, actor.orgId));
      if (loc) places.push({ itemId: id, locationId: loc, lotNumber: null, qty: 0 });
    }
  }
  if (!places.length) throw new CountError(input.kind === "due" ? "Nothing is due for counting" : "Nothing on the shelf to count there");
  const number = await nextNumber(db, actor.orgId, "count");
  const [session] = await db
    .insert(countSessions)
    .values({
      orgId: actor.orgId,
      number,
      scope,
      locationId,
      abcClass,
      blind: input.blind ?? true,
      notes: input.notes ?? null,
      createdBy: actor.userId,
      ...(input.at ? { createdAt: input.at, updatedAt: input.at } : {}),
    })
    .returning();
  // The sheet walks the shelves: location by location, then by code.
  const [skus, codes] = await Promise.all([
    db
      .select({ id: items.id, sku: items.sku })
      .from(items)
      .where(inArray(items.id, [...new Set(places.map((p) => p.itemId))])),
    db
      .select({ id: locations.id, code: locations.code })
      .from(locations)
      .where(inArray(locations.id, [...new Set(places.map((p) => p.locationId))])),
  ]);
  const key = (p: { itemId: string; locationId: string; lotNumber: string | null }) =>
    `${codes.find((c) => c.id === p.locationId)?.code ?? ""}|${skus.find((x) => x.id === p.itemId)?.sku ?? ""}|${p.lotNumber ?? ""}`;
  const sorted = [...places].sort((a, b) => key(a).localeCompare(key(b)));
  await db
    .insert(countLines)
    .values(sorted.map((p) => ({ orgId: actor.orgId, sessionId: session.id, itemId: p.itemId, locationId: p.locationId, lotNumber: p.lotNumber ?? null, abcClass: classes.get(p.itemId) ?? "C" })));
  await audit(db, { ...actor, action: "count.create", entityType: "count", entityId: session.id, data: { scope, lines: sorted.length } });
  return session;
}

async function firstStockLocation(db: DbOrTx, orgId: string): Promise<string | null> {
  const [loc] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.type, "stock"), eq(locations.active, true)))
    .orderBy(asc(locations.code))
    .limit(1);
  return loc?.id ?? null;
}

async function getSession(db: DbOrTx, orgId: string, id: string) {
  const [s] = await db
    .select()
    .from(countSessions)
    .where(and(eq(countSessions.id, id), eq(countSessions.orgId, orgId)));
  if (!s) throw new CountError("Count not found");
  return s;
}

/**
 * Record what was found. The book quantity is read now, so later movements are
 * not variances. A blind counter never sees it.
 */
export async function enterCount(db: DbOrTx, actor: Actor, input: { lineId: string; countedQty: number; employeeId?: string | null; note?: string | null; at?: Date }) {
  const [line] = await db
    .select()
    .from(countLines)
    .where(and(eq(countLines.id, input.lineId), eq(countLines.orgId, actor.orgId)));
  if (!line) throw new CountError("Count line not found");
  const s = await getSession(db, actor.orgId, line.sessionId);
  if (s.status === "posted" || s.status === "cancelled") throw new CountError(`${s.number} is ${s.status}`);
  const counted = round4(Number(input.countedQty));
  if (!(counted >= 0)) throw new CountError("A count cannot be below zero");
  const book = await bookQty(db, actor.orgId, line.itemId, line.locationId, line.lotNumber);
  const [it] = await db.select({ avgCost: items.avgCost }).from(items).where(eq(items.id, line.itemId));
  const [u] = await db
    .update(countLines)
    .set({
      countedQty: counted,
      bookQty: book,
      unitCost: Number(it?.avgCost ?? 0),
      status: "counted",
      countedAt: input.at ?? new Date(),
      countedBy: input.employeeId ?? null,
      countedByUser: input.employeeId ? null : actor.userId,
      note: input.note ?? line.note,
      updatedAt: new Date(),
    })
    .where(eq(countLines.id, line.id))
    .returning();
  await settleStatus(db, s.id);
  return u;
}

/** Something on the shelf that is not on the sheet: add it and count it. */
export async function addFoundLine(
  db: DbOrTx,
  actor: Actor,
  input: { sessionId: string; itemId: string; locationId: string; lotNumber?: string | null; countedQty: number; employeeId?: string | null },
) {
  const s = await getSession(db, actor.orgId, input.sessionId);
  if (s.status === "posted" || s.status === "cancelled") throw new CountError(`${s.number} is ${s.status}`);
  const [it] = await db
    .select()
    .from(items)
    .where(and(eq(items.id, input.itemId), eq(items.orgId, actor.orgId)));
  if (!it) throw new CountError("Item not found");
  const classes = await abcClasses(db, actor.orgId);
  const existing = (
    await db
      .select()
      .from(countLines)
      .where(and(eq(countLines.sessionId, s.id), eq(countLines.itemId, it.id), eq(countLines.locationId, input.locationId)))
  ).find((l) => (l.lotNumber ?? null) === (input.lotNumber ?? null));
  const lineId =
    existing?.id ??
    (
      await db
        .insert(countLines)
        .values({ orgId: actor.orgId, sessionId: s.id, itemId: it.id, locationId: input.locationId, lotNumber: input.lotNumber ?? null, abcClass: classes.get(it.id) ?? "C", added: true })
        .returning()
    )[0].id;
  return enterCount(db, actor, { lineId, countedQty: input.countedQty, employeeId: input.employeeId });
}

async function bookQty(db: DbOrTx, orgId: string, itemId: string, locationId: string, lot: string | null): Promise<number> {
  const conds = [eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.itemId, itemId), eq(inventoryTransactions.locationId, locationId)];
  conds.push(lot ? eq(inventoryTransactions.lotNumber, lot) : sql`${inventoryTransactions.lotNumber} is null`);
  const [row] = await db
    .select({ q: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
    .from(inventoryTransactions)
    .where(and(...conds));
  return round4(row?.q ?? 0);
}

/** What the book says now for each line on a sheet: for a counter who is not blind, and the printed sheet. */
export async function booksNow(db: DbOrTx, orgId: string, sessionId: string): Promise<Map<string, number>> {
  const lines = await db
    .select({ id: countLines.id, itemId: countLines.itemId, locationId: countLines.locationId, lot: countLines.lotNumber })
    .from(countLines)
    .where(and(eq(countLines.sessionId, sessionId), eq(countLines.orgId, orgId)));
  if (!lines.length) return new Map();
  const rows = await db
    .select({
      itemId: inventoryTransactions.itemId,
      locationId: inventoryTransactions.locationId,
      lot: inventoryTransactions.lotNumber,
      q: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number),
    })
    .from(inventoryTransactions)
    .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.itemId, [...new Set(lines.map((l) => l.itemId))])))
    .groupBy(inventoryTransactions.itemId, inventoryTransactions.locationId, inventoryTransactions.lotNumber);
  const key = (itemId: string, locationId: string | null, lot: string | null) => `${itemId}|${locationId}|${lot || ""}`;
  const by = new Map<string, number>();
  for (const r of rows) by.set(key(r.itemId, r.locationId, r.lot), round4((by.get(key(r.itemId, r.locationId, r.lot)) ?? 0) + r.q));
  return new Map(lines.map((l) => [l.id, by.get(key(l.itemId, l.locationId, l.lot)) ?? 0]));
}

/** A sheet with every line counted goes to review; a recount sends it back. */
async function settleStatus(db: DbOrTx, sessionId: string) {
  const lines = await db.select({ status: countLines.status }).from(countLines).where(eq(countLines.sessionId, sessionId));
  const open = lines.some((l) => l.status === "pending" || l.status === "recount");
  await db
    .update(countSessions)
    .set({ status: open ? "open" : "review", updatedAt: new Date() })
    .where(and(eq(countSessions.id, sessionId), inArray(countSessions.status, ["open", "review"])));
}

/** Send lines back to the counter: their count is cleared and the sheet reopens. */
export async function requestRecount(db: DbOrTx, actor: Actor, sessionId: string, lineIds: string[]) {
  const s = await getSession(db, actor.orgId, sessionId);
  if (s.status === "posted" || s.status === "cancelled") throw new CountError(`${s.number} is ${s.status}`);
  if (!lineIds.length) throw new CountError("Pick the lines to count again");
  await db
    .update(countLines)
    .set({ status: "recount", countedQty: null, bookQty: null, countedAt: null, updatedAt: new Date() })
    .where(and(eq(countLines.sessionId, s.id), inArray(countLines.id, lineIds)));
  await settleStatus(db, s.id);
  await audit(db, { ...actor, action: "count.recount", entityType: "count", entityId: s.id, data: { lines: lineIds.length } });
}

/**
 * Post the sheet: every counted line with a difference becomes an adjustment
 * at average cost (Inventory against Inventory adjustment); lines that match
 * post nothing but still count towards accuracy. Lines not counted are dropped.
 */
export async function postCount(db: DbOrTx, actor: Actor, sessionId: string, opts: { at?: Date } = {}) {
  const at = opts.at ?? new Date();
  const s = await getSession(db, actor.orgId, sessionId);
  if (s.status === "posted") throw new CountError(`${s.number} is already posted`);
  if (s.status === "cancelled") throw new CountError(`${s.number} was cancelled`);
  const lines = await db.select().from(countLines).where(eq(countLines.sessionId, s.id));
  const counted = lines.filter((l) => l.status === "counted");
  if (!counted.length) throw new CountError("Nothing has been counted yet");
  let up = 0;
  let down = 0;
  for (const l of counted) {
    const variance = round4(Number(l.countedQty) - Number(l.bookQty));
    if (Math.abs(variance) > 1e-9) {
      const { value } = await moveStock(db, {
        orgId: actor.orgId,
        userId: actor.userId,
        itemId: l.itemId,
        locationId: l.locationId,
        qty: variance,
        type: "adjust",
        // Found stock comes in at the cost it was counted at; missing stock leaves at average.
        unitCost: variance > 0 ? Number(l.unitCost) : undefined,
        lotNumber: l.lotNumber,
        refType: "count",
        refId: s.id,
        memo: `${s.number}: ${Number(l.countedQty)} found, ${Number(l.bookQty)} on book`,
        glEvent: variance > 0 ? "inventory.adjust_up" : "inventory.adjust_down",
        allowNegative: true,
        // The line is one lot (or no lot) at one place: the difference belongs to exactly that.
        exactLot: true,
        date: opts.at ? at.toISOString().slice(0, 10) : undefined,
      });
      if (variance > 0) up += value;
      else down += value;
    }
    await db.update(countLines).set({ status: "posted", updatedAt: new Date() }).where(eq(countLines.id, l.id));
  }
  await db.delete(countLines).where(and(eq(countLines.sessionId, s.id), inArray(countLines.status, ["pending", "recount"] as CountLineStatus[])));
  await db.update(countSessions).set({ status: "posted", postedAt: at, postedBy: actor.userId, updatedAt: at }).where(eq(countSessions.id, s.id));
  await audit(db, { ...actor, action: "count.post", entityType: "count", entityId: s.id, data: { lines: counted.length, up: round4(up), down: round4(down) } });
  return { lines: counted.length, up: round4(up), down: round4(down) };
}

export async function cancelCount(db: DbOrTx, actor: Actor, sessionId: string) {
  const s = await getSession(db, actor.orgId, sessionId);
  if (s.status === "posted") throw new CountError("A posted count cannot be cancelled; count again instead");
  await db.update(countSessions).set({ status: "cancelled", updatedAt: new Date() }).where(eq(countSessions.id, s.id));
  await audit(db, { ...actor, action: "count.cancel", entityType: "count", entityId: s.id });
}

export type CountLineView = {
  id: string;
  itemId: string;
  sku: string;
  name: string;
  uom: string;
  locationId: string;
  location: string;
  locationName: string;
  lotNumber: string | null;
  abcClass: string | null;
  status: string;
  bookQty: number | null;
  countedQty: number | null;
  variance: number | null;
  varianceValue: number | null;
  right: boolean | null;
  countedAt: Date | null;
  countedBy: string | null;
  added: boolean;
  note: string | null;
};

export async function countDetail(db: DbOrTx, orgId: string, sessionId: string) {
  const s = await getSession(db, orgId, sessionId);
  const rows = await db
    .select({ l: countLines, sku: items.sku, name: items.name, uom: items.uom, loc: locations.code, locName: locations.name, who: employees.name })
    .from(countLines)
    .innerJoin(items, eq(items.id, countLines.itemId))
    .innerJoin(locations, eq(locations.id, countLines.locationId))
    .leftJoin(employees, eq(employees.id, countLines.countedBy))
    .where(eq(countLines.sessionId, s.id))
    .orderBy(asc(locations.code), asc(items.sku));
  const lines: CountLineView[] = rows.map(({ l, sku, name, uom, loc, locName, who }) => {
    const counted = l.countedQty === null ? null : Number(l.countedQty);
    const book = l.bookQty === null ? null : Number(l.bookQty);
    const variance = counted === null || book === null ? null : round4(counted - book);
    return {
      id: l.id,
      itemId: l.itemId,
      sku,
      name,
      uom,
      locationId: l.locationId,
      location: loc,
      locationName: locName,
      lotNumber: l.lotNumber,
      abcClass: l.abcClass,
      status: l.status,
      bookQty: book,
      countedQty: counted,
      variance,
      varianceValue: variance === null ? null : round4(variance * Number(l.unitCost)),
      right: counted === null || book === null ? null : isRight(book, counted, l.abcClass),
      countedAt: l.countedAt,
      countedBy: who,
      added: l.added,
      note: l.note,
    };
  });
  const done = lines.filter((l) => l.countedQty !== null);
  return {
    session: s,
    lines,
    counted: done.length,
    right: done.filter((l) => l.right).length,
    varianceValue: round4(done.reduce((sum, l) => sum + (l.varianceValue ?? 0), 0)),
    grossVariance: round4(done.reduce((sum, l) => sum + Math.abs(l.varianceValue ?? 0), 0)),
  };
}

export async function listCounts(db: DbOrTx, orgId: string, opts: { open?: boolean } = {}) {
  const conds = [eq(countSessions.orgId, orgId)];
  if (opts.open) conds.push(inArray(countSessions.status, ["open", "review"]));
  const sessions = await db
    .select()
    .from(countSessions)
    .where(and(...conds))
    .orderBy(desc(countSessions.createdAt))
    .limit(100);
  if (!sessions.length) return [];
  const stats = await db
    .select({
      sessionId: countLines.sessionId,
      lines: sql<number>`count(*)`.mapWith(Number),
      counted: sql<number>`count(${countLines.countedQty})`.mapWith(Number),
    })
    .from(countLines)
    .where(
      inArray(
        countLines.sessionId,
        sessions.map((s) => s.id),
      ),
    )
    .groupBy(countLines.sessionId);
  return sessions.map((s) => ({ ...s, lines: stats.find((x) => x.sessionId === s.id)?.lines ?? 0, counted: stats.find((x) => x.sessionId === s.id)?.counted ?? 0 }));
}

/**
 * Count accuracy: the share of posted lines that were right within their
 * class's tolerance, per location and week. This is what Today trends.
 */
export async function countAccuracy(db: DbOrTx, orgId: string, from: string) {
  const rows = await db
    .select({
      at: countLines.countedAt,
      book: countLines.bookQty,
      counted: countLines.countedQty,
      cls: countLines.abcClass,
      locationId: locations.id,
      location: locations.code,
      locationName: locations.name,
    })
    .from(countLines)
    .innerJoin(locations, eq(locations.id, countLines.locationId))
    .where(and(eq(countLines.orgId, orgId), eq(countLines.status, "posted"), isNotNull(countLines.countedAt), gte(countLines.countedAt, new Date(`${from}T00:00:00Z`))));
  return rows.map((r) => ({
    day: r.at ? r.at.toISOString().slice(0, 10) : "",
    right: isRight(Number(r.book), Number(r.counted), r.cls),
    locationId: r.locationId,
    location: r.location,
    locationName: r.locationName,
  }));
}

/** Accuracy per location over a window, worst first. */
export async function accuracyByLocation(db: DbOrTx, orgId: string, from: string) {
  const rows = await countAccuracy(db, orgId, from);
  const by = new Map<string, { location: string; locationName: string; lines: number; right: number }>();
  for (const r of rows) {
    const e = by.get(r.locationId) ?? { location: r.location, locationName: r.locationName, lines: 0, right: 0 };
    e.lines += 1;
    if (r.right) e.right += 1;
    by.set(r.locationId, e);
  }
  return [...by.entries()].map(([locationId, e]) => ({ locationId, ...e, pct: e.lines ? round4((e.right / e.lines) * 100) : null })).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0));
}

/** On hand at one place, for a counter who is not blind. */
export async function onHandAt(db: DbOrTx, orgId: string, itemId: string, locationId: string) {
  return onHand(db, orgId, itemId, locationId);
}
