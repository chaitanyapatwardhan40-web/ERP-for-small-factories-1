import type { Cell, Line } from "./pdf";
import { EMPTY_DOC, type ReadDoc, type ReadLine } from "./types";
import { normalizeEmail, normalizeName } from "@/lib/similar";

/**
 * Reading a PDF's own text with no model: the labels a bill or a purchase
 * order uses for its number, dates and totals, and the table under a header
 * row with quantity, price and amount columns. It reads documents made by
 * accounting and ordering software well and gives up on scans; whatever it is
 * unsure of is listed, and the person checks it before anything is saved.
 */

export type ReadHints = {
  kind: "bill" | "order";
  /** Our own company: its name and email are never the sender's. */
  ourName: string;
  ourEmails?: string[];
  /** The vendors (on a bill) or customers (on an order) on file, to recognise the sender by. */
  parties?: { name: string; email?: string | null }[];
};

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

export function parseAmount(raw: string): number | null {
  let t = raw.trim();
  if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t) || /-$/.test(t);
  t = t.replace(/USD|EUR|GBP|CAD|AUD|US\$/gi, "").replace(/[()\s$€£¥]/g, "");
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(t) || /^\d+,\d{2}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else t = t.replace(/,/g, "");
  t = t.replace(/^-|-$/g, "");
  if (!/^\d*\.?\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

const iso = (y: number, m: number, d: number) => {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? dt.toISOString().slice(0, 10) : null;
};

export function parseDate(raw: string): string | null {
  const s = raw.trim();
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/\b(\d{1,2})([./-])(\d{1,2})\2(\d{2,4})\b/);
  if (m) {
    const a = +m[1], b = +m[3], y = +m[4];
    // A dot is the European order; a first number over 12 must be the day; otherwise month first.
    return m[2] === "." || a > 12 ? iso(y, b, a) : iso(y, a, b);
  }
  m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?[\s,-]+(\d{4})\b/);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return iso(+m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]);
  m = s.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return iso(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]);
  return null;
}

const isCode = (v: string) => /^#?\s?[A-Za-z0-9][A-Za-z0-9\-/._]{0,29}$/.test(v.trim()) && /\d/.test(v);
const isDate = (v: string) => parseDate(v) !== null;
const isText = (v: string) => v.trim().length > 0 && v.trim().length <= 60;

/** The value next to a label: after it in the same cell, in the next cell, or right under it. */
function valueAfter(lines: Line[], labelIn: RegExp, accept: (v: string) => boolean, exclude?: RegExp): string | null {
  // A label ends at a space, a colon, a # or the end: "PO-00042" is a value, not the label "PO".
  const label = new RegExp(`${labelIn.source}(?![\\w-])`, labelIn.flags);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (let c = 0; c < line.cells.length; c++) {
      const cell = line.cells[c];
      const m = cell.text.match(label);
      if (!m || (exclude && exclude.test(cell.text))) continue;
      const rest = cell.text
        .slice((m.index ?? 0) + m[0].length)
        .replace(/^[\s:#.\-–]+/, "")
        .trim();
      if (rest && accept(rest)) return rest;
      const next = line.cells[c + 1];
      if (next && !label.test(next.text) && accept(next.text)) return next.text;
      const below = lines[i + 1];
      if (below && below.page === line.page && line.y - below.y < line.size * 2.6) {
        const under = below.cells.find((b) => b.x < cell.end + 4 && b.end > cell.x - 4);
        if (under && accept(under.text)) return under.text;
      }
    }
  }
  return null;
}

/** A total: the last amount on the line its label is on, read from the bottom of the document up. */
function totalOf(lines: Line[], label: RegExp, exclude?: RegExp): number | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const at = line.cells.findIndex((c) => label.test(c.text) && !(exclude && exclude.test(c.text)));
    if (at < 0) continue;
    const after = line.cells.slice(at);
    for (let k = after.length - 1; k >= 0; k--) {
      const own = k === 0 ? after[0].text.replace(label, "") : after[k].text;
      const v = parseAmount(own.replace(/^[\s:]+/, ""));
      if (v !== null) return v;
    }
  }
  return null;
}

// --- The table -----------------------------------------------------------------------------------

type Col = "qty" | "part" | "desc" | "price" | "amount" | "date" | "unit";
const HEAD: [Col, RegExp][] = [
  ["qty", /^(qty|quantity|qty\.?\s*(ordered|shipped|billed|invoiced)|units|ordered|shipped|quant\.?)$/i],
  ["part", /^(item|item\s*(no\.?|#|code|number)|part|part\s*(no\.?|number|#)|sku|code|product\s*code|catalog\s*#?|article|ref\.?)$/i],
  ["desc", /^(description|item\s*description|product|details?|product\s*description|item\s*\/\s*description)$/i],
  ["price", /^(unit\s*price|price|rate|unit\s*cost|cost|each|price\s*each|u\/?price|unit\s*rate)$/i],
  ["amount", /^(amount|total|line\s*total|ext\.?(ended)?(\s*(price|amount|total))?|net|net\s*amount|value)$/i],
  ["date", /^(due|delivery|required|need(ed)?\s*by|date\s*required|ship\s*date|delivery\s*date|due\s*date|req\.?\s*date)$/i],
  ["unit", /^(uom|u\/m|unit|um)$/i],
];

function headerOf(line: Line): { col: Col; cell: Cell }[] | null {
  const cols: { col: Col; cell: Cell }[] = [];
  for (const cell of line.cells) {
    const hit = HEAD.find(([, re]) => re.test(cell.text.trim()));
    if (hit && !cols.some((c) => c.col === hit[0])) cols.push({ col: hit[0], cell });
  }
  const has = (k: Col) => cols.some((c) => c.col === k);
  return cols.length >= 3 && (has("qty") || has("amount")) && (has("desc") || has("part")) ? cols : null;
}

/** Which header column a cell sits under: the one it overlaps most, else the nearest. */
function columnOf(cols: { col: Col; cell: Cell }[], cell: Cell): Col {
  let best: Col = cols[0].col;
  let score = -Infinity;
  for (const c of cols) {
    const overlap = Math.min(c.cell.end, cell.end) - Math.max(c.cell.x, cell.x);
    const distance = Math.abs((c.cell.x + c.cell.end) / 2 - (cell.x + cell.end) / 2);
    const s = overlap > 0 ? 1000 + overlap : -distance;
    if (s > score) {
      score = s;
      best = c.col;
    }
  }
  return best;
}

const STOP = /\b(sub\s*-?\s*total|total|tax|freight|shipping|amount\s*due|balance\s*due|notes?:|terms\s*and|thank\s*you)\b/i;

function splitPart(text: string): { partNo: string | null; description: string } {
  const m = text.match(/^([A-Z0-9][A-Z0-9\-_./]{2,})\s+(.*)$/);
  if (m && /\d|-/.test(m[1]) && m[1] === m[1].toUpperCase() && m[2]) return { partNo: m[1], description: m[2] };
  return { partNo: null, description: text };
}

function tableLines(lines: Line[]): { rows: ReadLine[]; unsure: string[]; found: boolean } {
  const rows: ReadLine[] = [];
  const unsure: string[] = [];
  const at = lines.findIndex((l) => headerOf(l));
  if (at < 0) return { rows, unsure, found: false };
  const cols = headerOf(lines[at])!;
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i];
    if (headerOf(line)) continue;
    const byCol: Partial<Record<Col, string>> = {};
    for (const cell of line.cells) {
      const col = columnOf(cols, cell);
      byCol[col] = byCol[col] ? `${byCol[col]} ${cell.text}` : cell.text;
    }
    const qty = byCol.qty ? parseAmount(byCol.qty.replace(/[a-z]+$/i, "")) : null;
    const price = byCol.price ? parseAmount(byCol.price) : null;
    const amount = byCol.amount ? parseAmount(byCol.amount) : null;
    const words = [byCol.part, byCol.desc].filter(Boolean).join(" ").trim();
    // The totals under the table end it.
    if (qty === null && STOP.test(line.text)) break;
    if (qty === null && !words) continue;
    if (qty === null && price === null && amount === null) {
      if (STOP.test(line.text) || !words) break;
      // A description running onto a second line.
      const last = rows.at(-1);
      if (last && rows.length && !/:\s*$/.test(words)) last.description = `${last.description} ${words}`.trim();
      continue;
    }
    if (STOP.test(byCol.desc ?? byCol.part ?? "") && !byCol.qty) break;
    const split = byCol.part ? { partNo: byCol.part.trim(), description: byCol.desc?.trim() || byCol.part.trim() } : splitPart(words);
    const row: ReadLine = { partNo: split.partNo, description: split.description, qty, unitPrice: price, amount, neededBy: byCol.date ? parseDate(byCol.date) : null };
    rows.push(row);
  }
  rows.forEach((r, i) => fill(r, i, unsure));
  return { rows, unsure, found: true };
}

/** With no header row: lines that end in a quantity, a price and their product. */
function looseLines(lines: Line[]): { rows: ReadLine[]; unsure: string[] } {
  const rows: ReadLine[] = [];
  const unsure: string[] = [];
  for (const line of lines) {
    const tokens = line.cells.flatMap((c) => c.text.split(/\s+/));
    const nums: number[] = [];
    let k = tokens.length - 1;
    while (k >= 0 && nums.length < 3) {
      const v = parseAmount(tokens[k]);
      if (v === null) break;
      nums.unshift(v);
      k--;
    }
    if (nums.length < 2) continue;
    let qty: number | null = null, price: number, amount: number;
    let words = tokens.slice(0, k + 1);
    if (nums.length === 3) [qty, price, amount] = nums;
    else {
      [price, amount] = nums;
      const lead = parseAmount(words[0] ?? "");
      if (lead === null) continue;
      qty = lead;
      words = words.slice(1);
    }
    if (qty === null || Math.abs(qty * price - amount) > Math.max(0.02, Math.abs(amount) * 0.01)) continue;
    const text = words.join(" ").trim();
    if (!text || STOP.test(text)) continue;
    const split = splitPart(text);
    rows.push({ partNo: split.partNo, description: split.description, qty, unitPrice: price, amount, neededBy: null });
  }
  rows.forEach((r, i) => fill(r, i, unsure));
  return { rows, unsure };
}

/** Work out a missing quantity, price or amount from the other two, and say where they disagree. */
function fill(r: ReadLine, i: number, unsure: string[]) {
  if (r.qty !== null && r.unitPrice !== null && r.amount === null) r.amount = Math.round(r.qty * r.unitPrice * 100) / 100;
  else if (r.qty !== null && r.amount !== null && r.unitPrice === null && r.qty !== 0) {
    r.unitPrice = Math.round((r.amount / r.qty) * 10000) / 10000;
    unsure.push(`lines.${i}.unitPrice`);
  } else if (r.qty === null && r.amount !== null && r.unitPrice) {
    r.qty = Math.round((r.amount / r.unitPrice) * 10000) / 10000;
    unsure.push(`lines.${i}.qty`);
  }
  if (r.qty !== null && r.unitPrice !== null && r.amount !== null && Math.abs(r.qty * r.unitPrice - r.amount) > Math.max(0.02, Math.abs(r.amount) * 0.01)) unsure.push(`lines.${i}.amount`);
  if (r.qty === null) unsure.push(`lines.${i}.qty`);
}

// --- Who sent it -----------------------------------------------------------------------------------

const TITLE = /^(invoice|tax\s*invoice|bill|purchase\s*order|order|statement|quote|quotation|receipt|packing\s*slip|remittance|credit\s*note)$/i;

function partyOf(lines: Line[], text: string, hints: ReadHints): { name: string | null; email: string | null; sure: boolean } {
  const ours = normalizeName(hints.ourName);
  const ourEmails = new Set((hints.ourEmails ?? []).map(normalizeEmail));
  const emails = [...text.matchAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g)].map((m) => m[0].toLowerCase()).filter((e) => !ourEmails.has(e));
  const flat = ` ${normalizeName(text)} `;
  let best: { name: string; at: number; len: number } | null = null;
  for (const p of hints.parties ?? []) {
    if (p.email && emails.includes(normalizeEmail(p.email))) return { name: p.name, email: normalizeEmail(p.email), sure: true };
    const n = normalizeName(p.name);
    if (n.length < 4 || n === ours) continue;
    const at = flat.indexOf(` ${n} `);
    if (at >= 0 && (!best || n.length > best.len || (n.length === best.len && at < best.at))) best = { name: p.name, at, len: n.length };
  }
  if (best) return { name: best.name, email: emails[0] ?? null, sure: true };
  // Not on file: the biggest words at the top of the first page, which are not a title or us.
  const top = lines.filter((l) => l.page === 1).slice(0, 12);
  const biggest = [...top]
    .flatMap((l) => l.cells.map((c) => ({ text: c.text, size: l.size })))
    .filter((c) => !TITLE.test(c.text.trim()) && normalizeName(c.text) !== ours && /[a-z]/i.test(c.text) && !/@|\d{3}/.test(c.text) && c.text.length >= 3)
    .sort((a, b) => b.size - a.size)[0];
  return { name: biggest?.text ?? null, email: emails[0] ?? null, sure: false };
}

function blockUnder(lines: Line[], label: RegExp): string | null {
  for (let i = 0; i < lines.length; i++) {
    const cell = lines[i].cells.find((c) => label.test(c.text));
    if (!cell) continue;
    const parts: string[] = [];
    const rest = cell.text.replace(label, "").replace(/^[\s:]+/, "").trim();
    if (rest) parts.push(rest);
    for (let k = i + 1; k < Math.min(lines.length, i + 5); k++) {
      const under = lines[k].cells.find((b) => b.x < cell.end + 30 && b.end > cell.x - 4 && Math.abs(b.x - cell.x) < 40);
      if (!under || headerOf(lines[k])) break;
      parts.push(under.text);
    }
    return parts.length ? parts.join(", ").slice(0, 300) : null;
  }
  return null;
}

export function readFromLines(lines: Line[], hints: ReadHints): ReadDoc {
  const doc: ReadDoc = { ...EMPTY_DOC, lines: [], unsure: [] };
  const text = lines.map((l) => l.text).join("\n");
  if (!text.trim()) return { ...doc, unsure: ["everything"] };
  const party = partyOf(lines, text, hints);
  doc.partyName = party.name;
  doc.partyEmail = party.email;
  if (!party.sure) doc.unsure.push("partyName");
  const code = (v: string | null) => v?.replace(/^#\s?/, "").trim() ?? null;
  if (hints.kind === "bill") {
    doc.number = code(valueAfter(lines, /\b(?:invoice|bill)\s*(?:no\.?|number|num\.?|#)/i, isCode) ?? valueAfter(lines, /\binvoice\b/i, isCode, /\bdate\b/i));
    doc.poNumber = code(valueAfter(lines, /\b(?:your\s*|customer\s*)?(?:p\.?\s?o\.?|purchase\s*order)\s*(?:no\.?|number|num\.?|#|ref\.?)?/i, isCode));
    doc.dueDate = parseDateOrNull(valueAfter(lines, /\b(?:due\s*date|payment\s*due|due\s*on|due\s*by|pay\s*by)\b/i, isDate));
  } else {
    doc.number = code(valueAfter(lines, /\b(?:purchase\s*order|p\.?\s?o\.?)\s*(?:no\.?|number|num\.?|#)/i, isCode) ?? valueAfter(lines, /\b(?:purchase\s*order|p\.?\s?o\.?)\b/i, isCode, /\bdate\b/i));
    doc.neededBy = parseDateOrNull(valueAfter(lines, /\b(?:required\s*(?:date|by)?|need(?:ed)?\s*by|deliver(?:y)?\s*(?:date|by)|ship\s*(?:date|by)|requested\s*(?:date|delivery)?|date\s*required|in\s*hands\s*by)\b/i, isDate));
    doc.shipTo = blockUnder(lines, /\b(?:ship\s*to|deliver\s*to|delivery\s*address)\b:?/i);
  }
  doc.date = parseDateOrNull(valueAfter(lines, /\b(?:invoice|bill|order|po|issue)?\s*date\b/i, isDate, /\b(?:due|ship|deliver\w*|required|need\w*|expir\w*|payment|request\w*)\s*date|date\s*required/i));
  doc.terms = valueAfter(lines, /\b(?:payment\s*)?terms\b/i, isText);
  for (const f of ["number", "date"] as const) if (!doc[f]) doc.unsure.push(f);

  const table = tableLines(lines);
  const got = table.found && table.rows.length ? table : { ...looseLines(lines), found: false };
  doc.lines = got.rows;
  doc.unsure.push(...got.unsure);
  if (!doc.lines.length) doc.unsure.push("lines");

  doc.subtotal = totalOf(lines, /\bsub\s*-?\s*total\b/i);
  doc.tax = totalOf(lines, /\b(?:sales\s*tax|tax|vat|gst|hst)\b/i, /\btax\s*(?:id|exempt|no|number|rate\s*%?\s*$)/i);
  doc.freight = totalOf(lines, /\b(?:freight|shipping(?:\s*(?:&|and)\s*handling)?|delivery|carriage|postage)\b/i, /\b(?:ship\s*to|ship\s*via|shipping\s*address|deliver\s*to|delivery\s*(?:date|address))\b/i);
  doc.total = totalOf(lines, /\b(?:grand\s*total|total\s*due|amount\s*due|balance\s*due|invoice\s*total|order\s*total|total)\b/i, /\bsub\s*-?\s*total\b/i);
  if (doc.total === null) doc.unsure.push("total");
  const sum = Math.round(doc.lines.reduce((s, l) => s + (l.amount ?? 0), 0) * 100) / 100;
  if (doc.subtotal !== null && doc.lines.length && Math.abs(sum - doc.subtotal) > 0.02) doc.unsure.push("lines");
  const currency = text.match(/\b(USD|CAD|EUR|GBP|AUD)\b/);
  doc.currency = currency ? currency[1] : text.includes("€") ? "EUR" : text.includes("£") ? "GBP" : null;
  doc.unsure = [...new Set(doc.unsure)];
  return doc;
}

function parseDateOrNull(v: string | null) {
  return v ? parseDate(v) : null;
}
