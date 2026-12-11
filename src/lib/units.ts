/**
 * A part can be bought in one unit and kept in another: bar stock by the bar
 * and used by the inch, wire by the spool and used by the foot, inserts by the
 * box and used one at a time. The part's own unit (`uom`) is the one it is
 * stocked, issued, counted and costed in. Its purchase unit, when it has one,
 * is what a PO line is written in, with how many stock units one holds.
 */
import { round4 } from "@/lib/money";

export type BoughtAs = { uom: string; purchaseUom?: string | null; purchaseFactor?: number | string | null };

/** The unit a PO line for this part is written in, and the stock units in one of them. */
export function buyUnit(it: BoughtAs): { uom: string; factor: number; converts: boolean } {
  const factor = Number(it.purchaseFactor ?? 1);
  const other = (it.purchaseUom ?? "").trim();
  if (other && other.toLowerCase() !== it.uom.toLowerCase() && factor > 0 && factor !== 1) return { uom: other, factor, converts: true };
  return { uom: it.uom, factor: 1, converts: false };
}

/** Purchase units into stock units. */
export const toStock = (qty: number, factor: number) => round4(Number(qty) * (Number(factor) || 1));

/** Things bought one at a time: a plate, a casting, a bearing. A length or a weight can be bought in part; these cannot. */
const COUNTED = new Set(["ea", "each", "pc", "pcs", "piece", "pieces", "unit", "units"]);

/**
 * Purchase units that cover a quantity in stock units, in whole ones where
 * the thing is bought whole: nobody buys a third of a bar, or 0.32 of a plate.
 * A part kept and bought by the foot or the pound is bought as it is needed.
 */
export function toBuy(stockQty: number, factor: number, uom?: string | null): number {
  const f = Number(factor) || 1;
  if (f === 1) return uom && COUNTED.has(uom.trim().toLowerCase()) ? Math.ceil(round4(stockQty) - 1e-9) : round4(stockQty);
  return Math.max(1, Math.ceil(Number(stockQty) / f - 1e-9));
}

/** A cost per stock unit as a cost per purchase unit, and back. */
export const costPerBuy = (costPerStock: number, factor: number) => round4(Number(costPerStock) * (Number(factor) || 1));
export const costPerStock = (costPerBuyUnit: number, factor: number) => round4(Number(costPerBuyUnit) / (Number(factor) || 1));

// Units written short stay as they are after any number: 720 in, 12 ea.
const SHORT = new Set(["ea", "each", "in", "ft", "yd", "mm", "cm", "m", "km", "lb", "kg", "g", "oz", "gal", "qt", "pt", "l", "ml", "pc", "pr", "dz", "doz", "dozen", "hr", "sqft", "sf", "lf", "bf", "c", "k"]);

/** A unit after a number, as it is said: 1 bar, 5 bars, 720 in, 3 boxes, 12 ea. Words take an s; short forms and symbols stay as they are. */
export function unitWord(n: number, uom: string | null | undefined): string {
  const u = (uom ?? "").trim();
  if (!u) return "";
  if (Math.abs(Number(n)) === 1 || SHORT.has(u.toLowerCase()) || /[^a-z]/i.test(u) || /s$/i.test(u)) return u;
  if (/^foot$/i.test(u)) return "feet";
  return /(x|ch|sh)$/i.test(u) ? `${u}es` : `${u}s`;
}

/** A quantity with its unit: "5 bars", "720 in". */
export function qtyWords(n: number, uom: string | null | undefined): string {
  const v = Math.round(Number(n) * 10000) / 10000;
  return `${v.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${unitWord(v, uom)}`.trim();
}

/** How a part is bought, in a line: "by the bar; 1 bar = 144 in". Empty when it is bought in its own unit. */
export function boughtWords(it: BoughtAs): string {
  const b = buyUnit(it);
  return b.converts ? `by the ${b.uom}; 1 ${b.uom} = ${qtyWords(b.factor, it.uom)}` : "";
}
