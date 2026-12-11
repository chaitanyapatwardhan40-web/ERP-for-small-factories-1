import { round4, roundPrice } from "@/lib/money";
import { costAt, type CostBreakdown, type CostModel } from "@/lib/costing";
import type { Estimate, EstimateMaterial, EstimateStep, QuoteBreak } from "@/lib/db/schema/sales";

export type { Estimate, EstimateMaterial, EstimateStep, QuoteBreak };

/**
 * A part not made yet, costed the way its routing and BOM will cost it once the
 * quote is won: run time kept to four places of an hour as a routing step keeps
 * it, stock per part to four places as a BOM line keeps it. Shared by the quote
 * form and the server, so the price on the screen is the price saved.
 */

/** Hours a part runs, as a routing step keeps it, from the minutes typed. */
export const runHours = (minutes: number) => round4((Number(minutes) || 0) / 60);

/** Stock one part uses, in the stock's unit, as a BOM line keeps it. */
export const perPart = (m: Pick<EstimateMaterial, "per">) => round4(Number(m.per) || 0);

/**
 * Stock per part when one bar, sheet or length makes `n` parts. Stock kept by
 * the inch and bought by the bar is counted by the bar here, the way an
 * estimator says it: 40 parts from a 144 in bar is 3.6 in a part.
 */
export const perFromOne = (n: number, holds = 1) => (Number(n) > 0 ? round4((Number(holds) > 0 ? Number(holds) : 1) / Number(n)) : 0);

/** One part's cost of a material line. */
export const materialCost = (m: Pick<EstimateMaterial, "unitCost" | "per">) => round4(round4(Number(m.unitCost) || 0) * perPart(m));

export const emptyEstimate = (): Estimate => ({ material: [], steps: [] });

/** True when the estimate holds something to cost. */
export const hasEstimate = (e: Estimate | null | undefined): e is Estimate => !!e && (e.material.length > 0 || e.steps.length > 0);

/** What the part's cost is built from: work center id → hourly rate prices the steps. */
export function estimateModel(e: Estimate, rates: Record<string, number>): CostModel {
  let material = 0;
  for (const m of e.material) material += round4(Number(m.unitCost) || 0) * perPart(m);
  let outside = 0;
  let setupLabor = 0;
  let runLabor = 0;
  for (const s of e.steps) {
    const rate = s.workCenterId ? Number(rates[s.workCenterId] ?? 0) : 0;
    outside += round4(Number(s.outsideCost) || 0);
    setupLabor += round4(Number(s.setupHours) || 0) * rate;
    runLabor += runHours(s.runMinutes) * rate;
  }
  return { material: round4(material), outside: round4(outside), setupLabor, runLabor };
}

/** Price from cost and margin, as the server prices a quote line: cost / (1 - margin), to the cent (`roundPrice`). */
export function priceAtMargin(cost: number, marginPct: number): number {
  const m = Math.min(99, Math.max(0, Number(marginPct) || 0));
  return cost ? roundPrice(cost / (1 - m / 100)) : 0;
}

/** A line at another quantity: the cost of one part there, and its price (typed, or from the margin). */
export function breakAt(split: CostBreakdown, qty: number, marginPct: number, typedPrice?: number | null): QuoteBreak {
  return {
    qty,
    unitPrice: typedPrice && typedPrice > 0 ? round4(typedPrice) : priceAtMargin(split.total, marginPct),
    materialCost: split.material,
    laborCost: split.labor,
    outsideCost: split.outside,
    overheadCost: split.overhead,
  };
}

/** The split for a quantity from a model, or none when the line has no model. */
export function splitAt(model: CostModel | null | undefined, qty: number, overheadPct: number): CostBreakdown | null {
  return model ? costAt(model, qty, overheadPct) : null;
}

/** Hours of a step for `qty` parts: the setup once, the run for each. */
export const stepHours = (s: Pick<EstimateStep, "setupHours" | "runMinutes">, qty: number) => round4((Number(s.setupHours) || 0) + runHours(s.runMinutes) * qty);
