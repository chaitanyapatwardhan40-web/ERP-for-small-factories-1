import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { items, vendors, workCenters } from "@/lib/db/schema";
import { round4 } from "@/lib/money";
import { hasEstimate, perFromOne, type Estimate, type EstimateMaterial, type EstimateStep } from "@/lib/estimate";
import { rollUpCost } from "@/modules/items/service";
import { buyUnit } from "@/lib/units";

/** Each work center's hourly rate. */
export async function workCenterRates(db: DbOrTx, orgId: string): Promise<Record<string, number>> {
  const rows = await db.select({ id: workCenters.id, rate: workCenters.hourlyRate }).from(workCenters).where(eq(workCenters.orgId, orgId));
  return Object.fromEntries(rows.map((r) => [r.id, Number(r.rate)]));
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * An estimate as the server keeps it: stock from Items at the cost a BOM line
 * will roll up (so the job costs what the quote said), work centers and vendors
 * of this company only, numbers as numbers, empty rows dropped. Null when
 * nothing is left to cost.
 */
export async function settleEstimate(db: DbOrTx, orgId: string, raw: Estimate | null | undefined, overheadPct = 0): Promise<Estimate | null> {
  if (!raw) return null;
  const mats = (Array.isArray(raw.material) ? raw.material : []).slice(0, 20);
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).slice(0, 30);
  // New stock typed with the name of stock already in Items is that stock, at its cost there.
  const typed = [...new Set(mats.filter((m) => m && !m.itemId && String(m.description ?? "").trim()).map((m) => String(m.description).trim().toLowerCase()))];
  const named = typed.length
    ? await db.select({ id: items.id, name: items.name }).from(items).where(and(eq(items.orgId, orgId), eq(items.type, "buy"), inArray(sql`lower(${items.name})`, typed)))
    : [];
  for (const m of mats) {
    if (!m || m.itemId) continue;
    const hit = named.find((n) => n.name.toLowerCase() === String(m.description ?? "").trim().toLowerCase());
    if (hit) m.itemId = hit.id;
  }
  const itemIds = [...new Set(mats.map((m) => m?.itemId).filter((x): x is string => typeof x === "string" && x.length === 36))];
  const wcIds = [...new Set(steps.map((s) => s?.workCenterId).filter((x): x is string => typeof x === "string" && x.length === 36))];
  const vIds = [...new Set(steps.map((s) => s?.vendorId).filter((x): x is string => typeof x === "string" && x.length === 36))];
  const [stock, wcs, vs] = await Promise.all([
    itemIds.length ? db.select().from(items).where(and(eq(items.orgId, orgId), inArray(items.id, itemIds))) : Promise.resolve([]),
    wcIds.length ? db.select({ id: workCenters.id, name: workCenters.name }).from(workCenters).where(and(eq(workCenters.orgId, orgId), inArray(workCenters.id, wcIds))) : Promise.resolve([]),
    vIds.length ? db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(and(eq(vendors.orgId, orgId), inArray(vendors.id, vIds))) : Promise.resolve([]),
  ]);
  const material: EstimateMaterial[] = [];
  for (const m of mats) {
    if (!m || typeof m !== "object") continue;
    const it = stock.find((s) => s.id === m.itemId);
    const fromOne = num(m.fromOne);
    // "From one" is from one piece as it is bought: a bar, when the stock is kept by the inch.
    const per = fromOne ? perFromOne(fromOne, it ? buyUnit(it).factor : 1) : round4(num(m.per));
    let unitCost = round4(num(m.unitCost));
    if (it) {
      // What the part's BOM line will roll up: a bought item's cost, a made one's own build-up.
      unitCost = it.type === "buy" || it.type === "service" ? round4(Number(it.standardCost) || Number(it.lastCost) || Number(it.avgCost) || 0) : (await rollUpCost(db, orgId, it.id, { overheadPct })).total;
    }
    const description = String(m.description ?? "").trim().slice(0, 200) || (it ? it.name : "");
    if (!it && !description) continue;
    if (!per && !unitCost) continue;
    material.push({ itemId: it?.id ?? null, description, uom: it ? it.uom : String(m.uom ?? "").trim().slice(0, 12) || "ea", unitCost, per, fromOne: fromOne || null });
  }
  const kept: EstimateStep[] = [];
  for (const s of steps) {
    if (!s || typeof s !== "object") continue;
    const wc = wcs.find((w) => w.id === s.workCenterId);
    const vendor = vs.find((v) => v.id === s.vendorId);
    const setupHours = round4(num(s.setupHours));
    const runMinutes = round4(num(s.runMinutes));
    const outsideCost = round4(num(s.outsideCost));
    if (!wc && !vendor && !setupHours && !runMinutes && !outsideCost) continue;
    const name = String(s.name ?? "").trim().slice(0, 120) || wc?.name || (vendor ? `Outside: ${vendor.name}` : "Step");
    kept.push({ name, workCenterId: wc?.id ?? null, setupHours, runMinutes, vendorId: vendor?.id ?? null, outsideCost });
  }
  const out = { material, steps: kept };
  return hasEstimate(out) ? out : null;
}
