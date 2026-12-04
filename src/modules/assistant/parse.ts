/** Pure text helpers for the assistant, kept apart from the server-only service so they can be unit tested. */

/** A document number anywhere in the text: SO-00057, "PO 12", INV-00087, PRJ-00003. */
export const NUMBER_RE = /\b(SO|PO|WO|INV|Q|SH|BILL|NCR|CAPA|CM|RC|PRJ|DS)-?(\d{3,6})\b/i;

/** An amount in the text, ignoring the digits of document numbers ("pay BILL-00012" has no amount). */
export function parseMoney(s: string): number | null {
  const m = s.replace(new RegExp(NUMBER_RE.source, "gi"), " ").match(/\$?\s*(\d[\d,]*(?:\.\d+)?)/);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

/** Hours in the text: "2.5 hours", "3h", "45 min". */
export function parseHours(s: string): number | null {
  const t = s.replace(new RegExp(NUMBER_RE.source, "gi"), " ");
  const h = t.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/i);
  if (h) return Number(h[1]);
  const m = t.match(/(\d+)\s*(?:minutes?|mins?|m)\b/i);
  if (m) return Math.round((Number(m[1]) / 60) * 100) / 100;
  return null;
}
