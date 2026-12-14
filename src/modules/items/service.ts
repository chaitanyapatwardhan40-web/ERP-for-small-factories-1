import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  bomLines,
  bomRevisions,
  items,
  routingOperations,
  routings,
  workCenters,
} from "@/lib/db/schema";
import { round4 } from "@/lib/money";
import { costAt, type CostBreakdown, type CostModel } from "@/lib/costing";

export type { CostBreakdown, CostModel };

export type OverheadPolicy = { overheadPct: number };

/** The active BOM revision for an item, or the latest draft if none is active. */
export async function activeBom(db: DbOrTx, orgId: string, itemId: string) {
  const revs = await db
    .select()
    .from(bomRevisions)
    .where(and(eq(bomRevisions.orgId, orgId), eq(bomRevisions.itemId, itemId)))
    .orderBy(asc(bomRevisions.createdAt));
  return revs.find((r) => r.status === "active") ?? revs.at(-1) ?? null;
}

export async function activeRouting(db: DbOrTx, orgId: string, itemId: string) {
  const revs = await db
    .select()
    .from(routings)
    .where(and(eq(routings.orgId, orgId), eq(routings.itemId, itemId)))
    .orderBy(asc(routings.createdAt));
  return revs.find((r) => r.status === "active") ?? revs.at(-1) ?? null;
}

/** Labour + outside cost per unit from the routing (setup amortised over lotSize). */
export async function routingCostPerUnit(
  db: DbOrTx,
  orgId: string,
  itemId: string,
  lotSize = 1,
): Promise<{ labor: number; outside: number; hoursPerUnit: number }> {
  const routing = await activeRouting(db, orgId, itemId);
  if (!routing) return { labor: 0, outside: 0, hoursPerUnit: 0 };
  const ops = await db
    .select({
      setupHours: routingOperations.setupHours,
      runHoursPerUnit: routingOperations.runHoursPerUnit,
      outsideCostPerUnit: routingOperations.outsideCostPerUnit,
      rate: workCenters.hourlyRate,
    })
    .from(routingOperations)
    .leftJoin(workCenters, eq(workCenters.id, routingOperations.workCenterId))
    .where(eq(routingOperations.routingId, routing.id));
  let labor = 0;
  let outside = 0;
  let hours = 0;
  const lot = Math.max(1, lotSize);
  for (const op of ops) {
    const hoursPerUnit = Number(op.runHoursPerUnit) + Number(op.setupHours) / lot;
    hours += hoursPerUnit;
    labor += hoursPerUnit * Number(op.rate ?? 0);
    outside += Number(op.outsideCostPerUnit);
  }
  return { labor: round4(labor), outside: round4(outside), hoursPerUnit: round4(hours) };
}

/**
 * Rolled-up standard cost of one unit, recursing through make items.
 * Buy items contribute their standard cost (or last cost when standard is 0).
 * Overhead is applied as a percentage of labour (the shop's policy).
 * The setup is spread over `lotSize` when given (a quote line, a work order),
 * otherwise over the item's batch size; a sub-assembly is costed at its own
 * batch size, since it is made in its own runs.
 */
export async function rollUpCost(
  db: DbOrTx,
  orgId: string,
  itemId: string,
  policy: OverheadPolicy = { overheadPct: 0 },
  lotSize?: number,
  seen: Set<string> = new Set(),
): Promise<CostBreakdown> {
  if (seen.has(itemId)) throw new Error("BOM loop detected");
  seen.add(itemId);
  const [item] = await db
    .select()
    .from(items)
    .where(and(eq(items.orgId, orgId), eq(items.id, itemId)));
  if (!item) throw new Error("Item not found");

  // A part the customer supplies costs nothing here: it is theirs.
  if (item.ownerCustomerId) return { material: 0, labor: 0, outside: 0, overhead: 0, total: 0 };
  if (item.type === "buy" || item.type === "service") {
    const unit = Number(item.standardCost) || Number(item.lastCost) || Number(item.avgCost) || 0;
    return { material: round4(unit), labor: 0, outside: 0, overhead: 0, total: round4(unit) };
  }

  const bom = await activeBom(db, orgId, itemId);
  let material = 0;
  let labor = 0;
  let outside = 0;
  let overhead = 0;
  if (bom) {
    const lines = await db.select().from(bomLines).where(eq(bomLines.bomRevisionId, bom.id));
    for (const line of lines) {
      const child = await rollUpCost(db, orgId, line.componentItemId, policy, undefined, new Set(seen));
      const qtyWithScrap = Number(line.qty) * (1 + Number(line.scrapPct) / 100);
      // A sub-assembly's full cost rolls into the parent's material cost.
      material += child.total * qtyWithScrap;
    }
  }
  if (item.type === "make") {
    const r = await routingCostPerUnit(db, orgId, itemId, lotSize ?? (Number(item.batchSize) || 1));
    labor = r.labor;
    outside = r.outside;
    overhead = round4((labor * policy.overheadPct) / 100);
  }
  const total = round4(material + labor + outside + overhead);
  return { material: round4(material), labor, outside, overhead, total };
}

/** opSeq: the routing step the part is used at (from the BOM line); null means the last step. */
export type ExplodedLine = { itemId: string; qty: number; level: number; opSeq: number | null };

/**
 * Single-level explosion of what a work order needs: direct components, with
 * phantom sub-assemblies flattened into their parts.
 */
export async function explodeForWorkOrder(
  db: DbOrTx,
  orgId: string,
  itemId: string,
  qty: number,
  level = 0,
  opSeq: number | null = null,
): Promise<ExplodedLine[]> {
  const bom = await activeBom(db, orgId, itemId);
  if (!bom) return [];
  const lines = await db.select().from(bomLines).where(eq(bomLines.bomRevisionId, bom.id));
  const out: ExplodedLine[] = [];
  const comps = lines.length
    ? await db.select().from(items).where(inArray(items.id, lines.map((l) => l.componentItemId)))
    : [];
  for (const line of lines) {
    const comp = comps.find((c) => c.id === line.componentItemId);
    const need = round4(qty * Number(line.qty) * (1 + Number(line.scrapPct) / 100));
    // A phantom's parts are used where the phantom is.
    const step = level === 0 ? (line.opSeq ?? null) : opSeq;
    if (comp?.type === "phantom") {
      out.push(...(await explodeForWorkOrder(db, orgId, comp.id, need, level + 1, step)));
    } else {
      out.push({ itemId: line.componentItemId, qty: need, level, opSeq: step });
    }
  }
  // Merge duplicates (same part used in two places).
  const merged = new Map<string, ExplodedLine>();
  for (const l of out) {
    const m = merged.get(l.itemId);
    if (m) m.qty = round4(m.qty + l.qty);
    else merged.set(l.itemId, { ...l });
  }
  return [...merged.values()];
}

/** Parents that use a component (where-used). */
export async function whereUsed(db: DbOrTx, orgId: string, componentItemId: string) {
  return db
    .select({
      parentId: bomRevisions.itemId,
      parentSku: items.sku,
      parentName: items.name,
      rev: bomRevisions.rev,
      status: bomRevisions.status,
      qty: bomLines.qty,
    })
    .from(bomLines)
    .innerJoin(bomRevisions, eq(bomRevisions.id, bomLines.bomRevisionId))
    .innerJoin(items, eq(items.id, bomRevisions.itemId))
    .where(and(eq(bomLines.orgId, orgId), eq(bomLines.componentItemId, componentItemId)));
}

/** Recompute and store standard cost for one item. */
export async function refreshStandardCost(
  db: DbOrTx,
  orgId: string,
  itemId: string,
  policy: OverheadPolicy,
) {
  const cost = await rollUpCost(db, orgId, itemId, policy);
  await db.update(items).set({ standardCost: cost.total, updatedAt: new Date() }).where(eq(items.id, itemId));
  return cost;
}

/**
 * The cost model of every active made part in a few queries: material per unit
 * (sub-assemblies at their own batch size, as rollUpCost costs them), outside
 * work per unit, and the routing's setup and run labour. A part in a BOM loop
 * is left out.
 */
export async function costModels(db: DbOrTx, orgId: string, overheadPct: number): Promise<Record<string, CostModel>> {
  const [all, boms, routs] = await Promise.all([
    db.select({ id: items.id, type: items.type, status: items.status, batchSize: items.batchSize, standardCost: items.standardCost, lastCost: items.lastCost, avgCost: items.avgCost }).from(items).where(eq(items.orgId, orgId)),
    db.select({ id: bomRevisions.id, itemId: bomRevisions.itemId, status: bomRevisions.status }).from(bomRevisions).where(eq(bomRevisions.orgId, orgId)).orderBy(asc(bomRevisions.createdAt)),
    db.select({ id: routings.id, itemId: routings.itemId, status: routings.status }).from(routings).where(eq(routings.orgId, orgId)).orderBy(asc(routings.createdAt)),
  ]);
  // The revision each item uses: the active one, else the latest (activeBom, activeRouting).
  const pick = <T extends { itemId: string; status: string }>(rows: T[]) => {
    const by = new Map<string, T>();
    for (const r of rows) {
      const cur = by.get(r.itemId);
      if (!cur || cur.status !== "active") by.set(r.itemId, r);
    }
    return by;
  };
  const bomOf = pick(boms);
  const routingOf = pick(routs);
  const bomIds = [...bomOf.values()].map((b) => b.id);
  const routingIds = [...routingOf.values()].map((r) => r.id);
  const [lines, ops] = await Promise.all([
    bomIds.length ? db.select({ revId: bomLines.bomRevisionId, componentItemId: bomLines.componentItemId, qty: bomLines.qty, scrapPct: bomLines.scrapPct }).from(bomLines).where(inArray(bomLines.bomRevisionId, bomIds)) : Promise.resolve([]),
    routingIds.length
      ? db
          .select({ routingId: routingOperations.routingId, setupHours: routingOperations.setupHours, runHoursPerUnit: routingOperations.runHoursPerUnit, outsideCostPerUnit: routingOperations.outsideCostPerUnit, rate: workCenters.hourlyRate })
          .from(routingOperations)
          .leftJoin(workCenters, eq(workCenters.id, routingOperations.workCenterId))
          .where(inArray(routingOperations.routingId, routingIds))
      : Promise.resolve([]),
  ]);
  const byId = new Map(all.map((i) => [i.id, i]));
  const total = new Map<string, number>();
  const parts = (itemId: string): { material: number; outside: number; setupLabor: number; runLabor: number } => {
    const bom = bomOf.get(itemId);
    let material = 0;
    for (const l of bom ? lines.filter((x) => x.revId === bom.id) : []) material += unitTotal(l.componentItemId, new Set([itemId])) * Number(l.qty) * (1 + Number(l.scrapPct) / 100);
    let outside = 0;
    let setupLabor = 0;
    let runLabor = 0;
    const routing = byId.get(itemId)?.type === "make" ? routingOf.get(itemId) : undefined;
    for (const op of routing ? ops.filter((o) => o.routingId === routing.id) : []) {
      outside += Number(op.outsideCostPerUnit);
      setupLabor += Number(op.setupHours) * Number(op.rate ?? 0);
      runLabor += Number(op.runHoursPerUnit) * Number(op.rate ?? 0);
    }
    return { material, outside, setupLabor, runLabor };
  };
  // One unit at its own batch size, rounded the way rollUpCost rounds it.
  function unitTotal(itemId: string, seen: Set<string>): number {
    const known = total.get(itemId);
    if (known !== undefined) return known;
    const it = byId.get(itemId);
    if (!it) throw new Error("Item not found");
    if (seen.has(itemId)) throw new Error("BOM loop detected");
    let t: number;
    if (it.type === "buy" || it.type === "service") t = round4(Number(it.standardCost) || Number(it.lastCost) || Number(it.avgCost) || 0);
    else {
      const next = new Set(seen).add(itemId);
      const bom = bomOf.get(itemId);
      let material = 0;
      for (const l of bom ? lines.filter((x) => x.revId === bom.id) : []) material += unitTotal(l.componentItemId, next) * Number(l.qty) * (1 + Number(l.scrapPct) / 100);
      if (it.type === "make") {
        const p = parts(itemId);
        const c = costAt({ ...p, material }, Number(it.batchSize) || 1, overheadPct);
        t = c.total;
      } else t = round4(material);
    }
    total.set(itemId, t);
    return t;
  }
  const out: Record<string, CostModel> = {};
  for (const it of all) {
    if (it.type !== "make" || it.status !== "active") continue;
    try {
      const p = parts(it.id);
      out[it.id] = p;
    } catch {
      /* a BOM loop: the line editor falls back to the stored cost */
    }
  }
  return out;
}
