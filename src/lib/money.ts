/**
 * Rounding helpers. Money math stays in numbers at 4 dp; display at 2.
 * Rounds the number as it reads in decimal, not its binary value: 50 x 65.6809
 * is 3,284.045 and rounds to 3,284.05 the way the printed figure does, where
 * multiplying the float by 100 first would land it a hair under and give .04.
 */
function decimalRound(n: number, places: number): number {
  if (!Number.isFinite(n)) return n;
  // Fifteen digits drop the float noise of a sum or a product (3284.0449999999996 reads 3284.045).
  const s = String(Number(n.toPrecision(15)));
  if (s.includes("e")) return Math.round((n + Number.EPSILON) * 10 ** places) / 10 ** places;
  return Number(`${Math.round(Number(`${s}e${places}`))}e-${places}`) || 0;
}
export const round4 = (n: number) => decimalRound(n, 4);
export const round2 = (n: number) => decimalRound(n, 2);

/**
 * A price worked out from a cost (cost and margin): to the cent, as a customer
 * is quoted, so the price shown times the quantity is the amount; under a
 * dollar, to a hundredth of a cent, where a cent is too coarse a step.
 */
export const roundPrice = (n: number) => (Math.abs(n) < 1 ? round4(n) : round2(n));

export function fmtMoney(n: number | null | undefined, currency = "USD") {
  // Rounded to the cent first, the way round2 rounds, so 3,284.045 prints as .05 however the float was reached.
  // "|| 0" also turns a negative zero into zero, so a balance never prints as -$0.00.
  const v = round2(Number(n ?? 0)) || 0;
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(v);
}

/** A price for one unit: to the cent, or to four places where it has more (a typed $0.0525, a price list's). */
export function fmtUnitPrice(n: number | null | undefined, currency = "USD") {
  const v = round4(Number(n ?? 0)) || 0;
  if (v === round2(v)) return fmtMoney(v, currency);
  return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(v);
}

/** A cost for one unit: to the cent, or to four places under a dollar (an inch of bar at $0.5167). */
export function fmtCost(n: number | null | undefined, currency = "USD") {
  return fmtUnitPrice(roundPrice(Number(n ?? 0)), currency);
}

/** The same figure for a form field: 47.74, or 0.0477. */
export function priceText(n: number) {
  const v = round4(n) || 0;
  return v === round2(v) ? v.toFixed(2) : String(v);
}

export function fmtQty(n: number | null | undefined) {
  const v = Number(n ?? 0);
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(v);
}

export function fmtPct(n: number | null | undefined) {
  return `${Number(n ?? 0).toFixed(1)}%`;
}

export function fmtDate(d: string | Date | null | undefined) {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d.length === 10 ? `${d}T00:00:00` : d) : d;
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

/** A day as a schedule shows it: Thu, Dec 18. The year is left out; a schedule looks weeks ahead, not years. */
export function fmtDay(d: string | null | undefined) {
  if (!d) return "";
  return new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

export function fmtDateTime(d: string | Date | null | undefined) {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** YYYY-MM-DD for today in local time (date columns). */
export function today(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}
