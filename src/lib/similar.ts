/**
 * Fuzzy matching for names, codes and addresses. Used before a record is
 * created (is this a duplicate?) and by the importer's preview.
 */

const NOISE = new Set(["inc", "inc.", "llc", "ltd", "ltd.", "co", "co.", "corp", "corp.", "company", "corporation", "the", "and", "&", "limited", "plc", "gmbh", "sa", "pty"]);

/** Lowercase, punctuation out, company suffixes out, one space between words. */
export function normalizeName(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !NOISE.has(w))
    .join(" ")
    .trim();
}

/** A code or SKU with the dashes, dots and spaces taken out: KIT-100 and KIT 100 are the same. */
export function normalizeCode(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function normalizeEmail(s: string | null | undefined): string {
  return (s ?? "").trim().toLowerCase();
}

/** Digits only, so (555) 123-4567 and 555.123.4567 match. */
export function normalizePhone(s: string | null | undefined): string {
  const d = (s ?? "").replace(/\D+/g, "");
  return d.length > 10 && d.startsWith("1") ? d.slice(1) : d;
}

/** The house number and the first word of the street, plus the postal code: enough to say "same place". */
export function addressKey(a: { line1?: string | null; postalCode?: string | null } | null | undefined): string {
  if (!a?.line1 || !a.postalCode) return "";
  const m = a.line1.toLowerCase().match(/^\s*(\d+[a-z]?)\s+([a-z0-9]+)/);
  if (!m) return "";
  return `${m[1]} ${m[2]} ${a.postalCode.replace(/\s+/g, "").slice(0, 5)}`;
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  const t = ` ${s} `;
  for (let i = 0; i < t.length - 1; i++) {
    const b = t.slice(i, i + 2);
    out.set(b, (out.get(b) ?? 0) + 1);
  }
  return out;
}

/** Dice coefficient on character bigrams of the normalized names: 0 (nothing alike) to 1 (the same). */
export function similarity(a: string, b: string): number {
  const x = normalizeName(a), y = normalizeName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const bx = bigrams(x), by = bigrams(y);
  let shared = 0;
  for (const [g, n] of bx) shared += Math.min(n, by.get(g) ?? 0);
  const total = [...bx.values()].reduce((s, n) => s + n, 0) + [...by.values()].reduce((s, n) => s + n, 0);
  return total ? (2 * shared) / total : 0;
}

/** Above this two names are "alike" for the duplicate warning. */
export const ALIKE = 0.82;
