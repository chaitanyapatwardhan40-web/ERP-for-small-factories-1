import { round4 } from "@/lib/money";

/** One unit's cost, split the way the cost card and the margins show it. */
export type CostBreakdown = {
  material: number;
  labor: number;
  outside: number;
  overhead: number;
  total: number;
};

/** What a made part's cost is built from, so a quote line can spread the setup over its own quantity. */
export type CostModel = { material: number; outside: number; setupLabor: number; runLabor: number };

/**
 * A cost model's split for one unit when `qty` are made in one run: the setup
 * is shared by the run, overhead is a share of labour. The same figures as
 * rollUpCost(…, qty) in src/modules/items/service.ts.
 */
export function costAt(m: CostModel, qty: number, overheadPct: number): CostBreakdown {
  const labor = round4(m.runLabor + m.setupLabor / Math.max(1, qty || 1));
  const outside = round4(m.outside);
  const overhead = round4((labor * overheadPct) / 100);
  return { material: round4(m.material), labor, outside, overhead, total: round4(m.material + labor + outside + overhead) };
}
