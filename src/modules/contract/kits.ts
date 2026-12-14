import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, inventoryTransactions, items, locations, salesOrderLines, salesOrders, workOrderMaterials, workOrderOperations, workOrders } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { round4, today as todayIso } from "@/lib/money";
import { materialsPlan, sourceWords } from "@/modules/production/materials";
import { issueMaterial, releaseWorkOrder } from "@/modules/production/service";

/**
 * Kits. A job's kit is everything it needs from the shelf, pulled before the
 * work starts. Clear to build says which open jobs could be kitted today: the
 * shelf is handed out in the order the jobs are due, so a part two jobs want
 * counts for the earlier one. Picking a kit issues what was pulled to the
 * job, from the place and the lot it was pulled from.
 */
export class KitError extends Error {}
type Actor = { orgId: string; userId: string };

/** picked: nothing left to pull. part: some pulled. none: not started. nothing: the job has no parts to pull by hand. */
export type KitState = "picked" | "part" | "none" | "nothing";

const OPEN = ["planned", "released", "in_progress"] as const;
/** Where a kit is pulled from: anywhere stock is kept, not quarantine and not the floor. */
const PICKABLE = sql`${locations.type} not in ('quarantine', 'wip')`;

/** For each job, the materials its backflush steps issue by themselves as they report: nobody picks those. */
async function automaticOf(db: DbOrTx, woIds: string[]) {
  const out = new Map<string, Set<number>>();
  if (!woIds.length) return { flagged: out, lastSeq: new Map<string, number>() };
  const ops = await db.select({ woId: workOrderOperations.workOrderId, seq: workOrderOperations.seq, backflush: workOrderOperations.backflush }).from(workOrderOperations).where(inArray(workOrderOperations.workOrderId, woIds)).orderBy(asc(workOrderOperations.seq));
  const lastSeq = new Map<string, number>();
  for (const o of ops) {
    lastSeq.set(o.woId, o.seq);
    if (o.backflush) out.set(o.woId, (out.get(o.woId) ?? new Set()).add(o.seq));
  }
  return { flagged: out, lastSeq };
}

function stateOf(lines: { required: number; issued: number; automatic: boolean }[]): KitState {
  const mine = lines.filter((l) => !l.automatic && l.required > 0);
  if (!mine.length) return "nothing";
  if (mine.every((l) => l.issued + 1e-9 >= l.required)) return "picked";
  return mine.some((l) => l.issued > 1e-9) ? "part" : "none";
}

export type KitPlace = { locationId: string; code: string; lot: string | null; qty: number; /** What to pull from here to fill the line. */ pick: number };
export type KitLine = {
  materialId: string;
  itemId: string;
  sku: string;
  name: string;
  uom: string;
  required: number;
  issued: number;
  /** Still to pull. */
  need: number;
  /** Issued by a step as it reports. */
  automatic: boolean;
  step: number | null;
  /** The customer who supplies it, when it is theirs. */
  suppliedBy: string | null;
  places: KitPlace[];
  /** On the shelf, in every place a kit is pulled from. */
  onShelf: number;
  /** What this job cannot have today: what the shelf lacks, and what jobs due earlier are counting on. */
  short: number;
  /** Where the rest comes from, in words, and the day. */
  coming: { words: string; on: string } | null;
  /** On the shelf, but counted on by jobs due earlier: not offered to this one. */
  kept: number;
};
export type Kit = { woId: string; number: string; status: string; sku: string; name: string; qty: number; uom: string; due: string | null; state: KitState; lines: KitLine[] };

/** A job's kit: each part still to pull, where it is, and what is not here. */
export async function kitFor(db: DbOrTx, orgId: string, workOrderId: string, opts: { today?: string } = {}): Promise<Kit | null> {
  const [row] = await db.select({ wo: workOrders, sku: items.sku, name: items.name, uom: items.uom }).from(workOrders).innerJoin(items, eq(items.id, workOrders.itemId)).where(and(eq(workOrders.id, workOrderId), eq(workOrders.orgId, orgId)));
  if (!row) return null;
  const mats = await db
    .select({ m: workOrderMaterials, sku: items.sku, name: items.name, uom: items.uom, home: items.defaultLocationId, owner: customers.name })
    .from(workOrderMaterials)
    .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
    .leftJoin(customers, eq(customers.id, items.ownerCustomerId))
    .where(eq(workOrderMaterials.workOrderId, row.wo.id))
    .orderBy(asc(items.sku));
  const { flagged, lastSeq } = await automaticOf(db, [row.wo.id]);
  const auto = flagged.get(row.wo.id) ?? new Set<number>();
  const last = lastSeq.get(row.wo.id) ?? null;
  const ids = [...new Set(mats.map((m) => m.m.itemId))];
  const open = (OPEN as readonly string[]).includes(row.wo.status);
  const [held, plan] = await Promise.all([
    ids.length
      ? db
          .select({
            itemId: inventoryTransactions.itemId,
            locationId: locations.id,
            code: locations.code,
            lot: inventoryTransactions.lotNumber,
            qty: sql<number>`sum(${inventoryTransactions.qty})`.mapWith(Number),
            first: sql<string>`min(${inventoryTransactions.postedAt})`,
          })
          .from(inventoryTransactions)
          .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
          .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.itemId, ids), PICKABLE))
          .groupBy(inventoryTransactions.itemId, locations.id, locations.code, inventoryTransactions.lotNumber)
          .having(sql`sum(${inventoryTransactions.qty}) > 0.00001`)
      : Promise.resolve([]),
    open ? materialsPlan(db, orgId, { today: opts.today }) : Promise.resolve(null),
  ]);
  const planned = plan?.jobs.get(row.wo.id)?.needs ?? [];
  const lines: KitLine[] = mats.map(({ m, sku, name, uom, home, owner }) => {
    const required = Number(m.qtyRequired);
    const issued = Number(m.qtyIssued);
    const automatic = auto.has(m.opSeq ?? last ?? -1);
    const need = round4(Math.max(0, required - issued));
    // The part's own place first, then lots oldest first, as stock leaves when nobody names a lot.
    const here = held
      .filter((h) => h.itemId === m.itemId)
      .sort((a, b) => Number(b.locationId === home) - Number(a.locationId === home) || a.code.localeCompare(b.code) || (a.lot === null ? -1 : b.lot === null ? 1 : String(a.first).localeCompare(String(b.first)) || a.lot.localeCompare(b.lot)));
    const onShelf = round4(here.reduce((s, h) => s + h.qty, 0));
    const p = planned.find((n) => n.itemId === m.itemId && (n.opSeq ?? null) === (m.opSeq ?? null)) ?? planned.find((n) => n.itemId === m.itemId);
    // What this job may take today: what the plan hands it once the jobs due before it have theirs.
    const mine = automatic ? 0 : round4(Math.min(need, onShelf, p ? p.fromShelf : need));
    let left = mine;
    const places = here.map((h) => {
      const pick = round4(Math.min(left, h.qty));
      left = round4(left - pick);
      return { locationId: h.locationId, code: h.code, lot: h.lot, qty: round4(h.qty), pick };
    });
    const short = automatic ? 0 : round4(Math.max(0, need - mine));
    return {
      materialId: m.id,
      itemId: m.itemId,
      sku,
      name,
      uom,
      required,
      issued,
      need,
      automatic,
      step: m.opSeq ?? last,
      suppliedBy: owner ?? null,
      places,
      onShelf,
      short,
      coming: p && p.short > 0 ? { words: sourceWords(p), on: p.readyOn } : null,
      kept: !automatic && mine < Math.min(need, onShelf) ? round4(onShelf - mine) : 0,
    };
  });
  return { woId: row.wo.id, number: row.wo.number, status: row.wo.status, sku: row.sku, name: row.name, qty: Number(row.wo.qty), uom: row.uom, due: row.wo.dueDate, state: stateOf(lines), lines };
}

export type Pick = { itemId: string; locationId: string; lotNumber?: string | null; qty: number };

/**
 * The kit is pulled: issue each pick to the job from the place and lot it
 * came from. A job not yet on the floor is released first: its kit is being
 * pulled, so it is going there. Nothing is taken that the shelf does not have.
 */
export async function pickKit(db: DbOrTx, actor: Actor, workOrderId: string, picks: Pick[]) {
  const [wo] = await db.select().from(workOrders).where(and(eq(workOrders.id, workOrderId), eq(workOrders.orgId, actor.orgId)));
  if (!wo) throw new KitError("Work order not found");
  if (!(OPEN as readonly string[]).includes(wo.status)) throw new KitError(`${wo.number} is ${wo.status.replaceAll("_", " ")}`);
  const todo = picks.map((p) => ({ ...p, qty: round4(Number(p.qty)), lotNumber: p.lotNumber?.trim() || null })).filter((p) => p.qty > 0);
  if (!todo.length) throw new KitError("Nothing was picked. Type what was pulled for at least one part.");
  const mats = await db.select({ m: workOrderMaterials, sku: items.sku, uom: items.uom }).from(workOrderMaterials).innerJoin(items, eq(items.id, workOrderMaterials.itemId)).where(eq(workOrderMaterials.workOrderId, wo.id));
  // Check everything before anything moves: a kit is pulled whole or the picker is told what is wrong.
  const want = new Map<string, number>();
  for (const p of todo) {
    const mat = mats.find((x) => x.m.itemId === p.itemId);
    if (!mat) throw new KitError("A part that was picked is not on this job.");
    want.set(p.itemId, round4((want.get(p.itemId) ?? 0) + p.qty));
    const [h] = await db
      .select({ qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
      .from(inventoryTransactions)
      .where(
        and(
          eq(inventoryTransactions.orgId, actor.orgId),
          eq(inventoryTransactions.itemId, p.itemId),
          eq(inventoryTransactions.locationId, p.locationId),
          p.lotNumber ? eq(inventoryTransactions.lotNumber, p.lotNumber) : sql`${inventoryTransactions.lotNumber} is null`,
        ),
      );
    if ((h?.qty ?? 0) + 1e-9 < p.qty) throw new KitError(`${mat.sku}: only ${round4(Math.max(0, h?.qty ?? 0))} ${mat.uom} ${p.lotNumber ? `of lot ${p.lotNumber} ` : ""}there, ${p.qty} picked. Count the shelf, or pick what is there.`);
  }
  for (const [itemId, qty] of want) {
    const mat = mats.find((x) => x.m.itemId === itemId)!;
    const left = round4(mats.filter((x) => x.m.itemId === itemId).reduce((sum, x) => sum + Number(x.m.qtyRequired) - Number(x.m.qtyIssued), 0));
    if (qty > left + 1e-9) throw new KitError(`${mat.sku}: the job needs ${Math.max(0, left)} ${mat.uom} more, ${qty} picked.`);
  }
  if (wo.status === "planned") await releaseWorkOrder(db, actor, wo.id);
  for (const p of todo) {
    await issueMaterial(db, actor, { workOrderId: wo.id, itemId: p.itemId, qty: p.qty, locationId: p.locationId, lotNumber: p.lotNumber, exactLot: true, memo: `Kit for ${wo.number}` });
  }
  const after = await kitFor(db, actor.orgId, wo.id);
  const open = (after?.lines ?? []).filter((l) => !l.automatic && l.need > 1e-9);
  await audit(db, { ...actor, action: "wo.kit", entityType: "wo", entityId: wo.id, data: { picks: todo.length, state: after?.state ?? null } });
  return { number: wo.number, picked: todo.length, state: after?.state ?? "none", open: open.map((l) => ({ sku: l.sku, need: l.need, uom: l.uom, coming: l.coming?.words ?? null })) };
}

export type BuildRow = {
  woId: string;
  number: string;
  status: string;
  sku: string;
  name: string;
  qty: number;
  uom: string;
  due: string | null;
  priority: number;
  customer: string | null;
  kit: KitState;
  /** Every part still to pull is on the shelf today, after the jobs due before it take theirs. */
  clear: boolean;
  /** The day its last part is in. */
  readyOn: string;
  waiting: { itemId: string | null; sku: string; name: string; short: number; uom: string; words: string; on: string; suppliedBy: string | null }[];
};

/**
 * Open jobs, in the order they are due, with whether each could be kitted
 * today and what the others wait for. A job whose kit is already pulled is
 * listed as picked, whatever the shelf holds now.
 */
export async function clearToBuild(db: DbOrTx, orgId: string, opts: { today?: string } = {}): Promise<{ today: string; rows: BuildRow[] }> {
  const today = opts.today ?? todayIso();
  const jobs = await db
    .select({ wo: workOrders, sku: items.sku, name: items.name, uom: items.uom, customer: customers.name })
    .from(workOrders)
    .innerJoin(items, eq(items.id, workOrders.itemId))
    .leftJoin(salesOrderLines, eq(salesOrderLines.id, workOrders.salesOrderLineId))
    .leftJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
    .leftJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.status, [...OPEN])))
    .orderBy(asc(workOrders.priority), sql`${workOrders.dueDate} asc nulls last`, asc(workOrders.number));
  if (!jobs.length) return { today, rows: [] };
  const ids = jobs.map((j) => j.wo.id);
  const [plan, mats, { flagged, lastSeq }] = await Promise.all([
    materialsPlan(db, orgId, { today }),
    db.select({ woId: workOrderMaterials.workOrderId, required: workOrderMaterials.qtyRequired, issued: workOrderMaterials.qtyIssued, opSeq: workOrderMaterials.opSeq }).from(workOrderMaterials).where(and(eq(workOrderMaterials.orgId, orgId), inArray(workOrderMaterials.workOrderId, ids))),
    automaticOf(db, ids),
  ]);
  const rows = jobs.map(({ wo, sku, name, uom, customer }) => {
    const auto = flagged.get(wo.id) ?? new Set<number>();
    const last = lastSeq.get(wo.id) ?? -1;
    const kit = stateOf(mats.filter((m) => m.woId === wo.id).map((m) => ({ required: Number(m.required), issued: Number(m.issued), automatic: auto.has(m.opSeq ?? last) })));
    const jm = plan.jobs.get(wo.id);
    const waiting = (jm?.needs ?? []).filter((n) => n.short > 0).map((n) => ({ itemId: n.itemId, sku: n.sku, name: n.name, short: n.short, uom: n.uom, words: sourceWords(n), on: n.readyOn, suppliedBy: n.suppliedBy }));
    return { woId: wo.id, number: wo.number, status: wo.status, sku, name, qty: Number(wo.qty), uom, due: wo.dueDate, priority: wo.priority, customer: customer ?? null, kit, clear: jm ? jm.clear : true, readyOn: jm?.readyOn ?? today, waiting };
  });
  return { today, rows };
}

/** Parts short for open jobs that a customer is to send, for the list that chases them. */
export async function waitingOnCustomers(db: DbOrTx, orgId: string, opts: { today?: string } = {}) {
  const { rows } = await clearToBuild(db, orgId, opts);
  const out = new Map<string, { itemId: string | null; sku: string; name: string; uom: string; customer: string; short: number; jobs: { woId: string; number: string; short: number }[] }>();
  for (const r of rows) {
    for (const w of r.waiting) {
      if (!w.suppliedBy) continue;
      const key = `${w.itemId}`;
      const cur = out.get(key) ?? { itemId: w.itemId, sku: w.sku, name: w.name, uom: w.uom, customer: w.suppliedBy, short: 0, jobs: [] };
      cur.short = round4(cur.short + w.short);
      cur.jobs.push({ woId: r.woId, number: r.number, short: w.short });
      out.set(key, cur);
    }
  }
  return [...out.values()].sort((a, b) => a.customer.localeCompare(b.customer) || a.sku.localeCompare(b.sku));
}

