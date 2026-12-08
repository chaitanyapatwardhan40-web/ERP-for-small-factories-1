import { z } from "zod";
import { NeedsConfirmation } from "@/lib/errors";

/** FormData -> plain object. Empty strings become undefined so optional fields work. */
export function formObject(formData: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of formData.entries()) {
    if (k.startsWith("$")) continue; // next.js internals
    if (typeof v !== "string") continue;
    if (k.includes("[")) continue; // line arrays are parsed separately
    // A later empty field never blanks a value already read (a warning echoes what was typed as hidden fields).
    if (v === "" && out[k] !== undefined) continue;
    out[k] = v === "" ? undefined : v;
  }
  return out;
}

/** What was typed, to echo back with a warning (a form is reset once its action answers). */
export const typed = (raw: Record<string, unknown>) => Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string")) as Record<string, string>;

/**
 * Parse repeated line inputs named like lines[0][itemId], lines[0][qty] into
 * an array of objects. Rows with no values at all are dropped.
 */
export function formLines(formData: FormData, prefix = "lines"): Record<string, string | undefined>[] {
  const rows = new Map<number, Record<string, string | undefined>>();
  const re = new RegExp(`^${prefix}\\[(\\d+)\\]\\[(\\w+)\\]$`);
  for (const [k, v] of formData.entries()) {
    const m = k.match(re);
    if (!m || typeof v !== "string") continue;
    const idx = Number(m[1]);
    const row = rows.get(idx) ?? {};
    row[m[2]] = v === "" ? undefined : v;
    rows.set(idx, row);
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, r]) => r)
    .filter((r) => Object.values(r).some((v) => v !== undefined));
}

export const num = z.coerce.number();
export const optNum = z.preprocess((v) => (v === undefined || v === "" ? undefined : v), z.coerce.number().optional());
export const optStr = z.string().trim().optional();
export const reqStr = z.string().trim().min(1, "Required");
export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
export const optDate = z.preprocess((v) => (v === undefined || v === "" ? undefined : v), dateStr.optional());
export const bool = z.preprocess((v) => v === "on" || v === "true" || v === "1", z.boolean());

/** Turn a Zod error into one readable line. */
export function zodMessage(err: z.ZodError): string {
  const first = err.issues[0];
  const path = first.path.join(".");
  return path ? `${path}: ${first.message}` : first.message;
}

/**
 * Run a handler and translate thrown errors into the form's { error } shape.
 * Given the form data, a NeedsConfirmation becomes a warning with a button to
 * go ahead, and what was typed is put back into the fields.
 */
export async function withFormErrors<T>(fn: () => Promise<T>, formData?: FormData): Promise<T | { error: string } | { warn: { text: string; matches: never[]; proceed: string; values: Record<string, string> } }> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof z.ZodError) return { error: zodMessage(e) };
    if (isRedirectError(e)) throw e;
    if (e instanceof NeedsConfirmation && formData) return { warn: { text: e.message, matches: [], proceed: e.proceed, values: typed(formObject(formData)) } };
    return { error: errorMessage(e) };
  }
}

/** Drizzle wraps driver errors; the useful text (unique violation, FK...) is in the cause. */
export function errorMessage(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause = (e as { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message) {
    const m = cause.message;
    if (/duplicate key|unique/i.test(m)) return "That number or code is already used. Try again.";
    if (/violates foreign key/i.test(m)) return "That record is still referenced by another record.";
    return e.message.startsWith("Failed query") ? m : `${e.message} (${m})`;
  }
  return e.message;
}

function isRedirectError(e: unknown): boolean {
  return typeof e === "object" && e !== null && "digest" in e && String((e as { digest?: string }).digest).startsWith("NEXT_REDIRECT");
}

/** Address fields named <prefix>Line1, <prefix>City... -> Address or null. */
export function pickAddress(o: Record<string, unknown>, p: string) {
  const a = {
    line1: o[`${p}Line1`] as string | undefined,
    line2: o[`${p}Line2`] as string | undefined,
    city: o[`${p}City`] as string | undefined,
    state: o[`${p}State`] as string | undefined,
    postalCode: o[`${p}PostalCode`] as string | undefined,
    country: o[`${p}Country`] as string | undefined,
  };
  return usableAddress(a);
}

/** An address with only a country (the form fills in US) is no address. */
export function usableAddress<A extends { line1?: string | null; city?: string | null; postalCode?: string | null }>(a: A | null | undefined): A | null {
  return a && [a.line1, a.city, a.postalCode].some((v) => typeof v === "string" && v.trim() !== "") ? a : null;
}

export function formatAddress(a: { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string; country?: string } | null | undefined): string[] {
  if (!a) return [];
  return [a.line1, a.line2, [a.city, a.state, a.postalCode].filter(Boolean).join(" "), a.country && a.country !== "US" ? a.country : undefined].filter(Boolean) as string[];
}
