import Papa from "papaparse";
import * as XLSX from "xlsx";

/** `preamble`: the text above the header row (a report's title and dates), used to tell what the file is. */
export type Sheet = { name: string; headers: string[]; rows: Record<string, string>[]; preamble?: string };

/**
 * Read CSV/TSV/XLSX bytes into header + string rows. Blank rows are dropped.
 * `isHeader` says which row is the header when the caller knows what its
 * columns are called: a sheet with a title block above the header is read
 * from the right row. Without it, or when no row answers, the first row that
 * looks like headings is taken.
 */
export function parseSpreadsheet(filename: string, data: Buffer, isHeader?: (cells: string[]) => boolean): Sheet[] {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls") || lower.endsWith(".xlsm")) {
    const wb = XLSX.read(data, { type: "buffer", cellDates: false });
    return wb.SheetNames.map((name) => {
      const ws = wb.Sheets[name];
      const matrix = XLSX.utils.sheet_to_json<(string | number | null)[]>(ws, { header: 1, raw: false, defval: "" });
      return fromMatrix(name, matrix.map((r) => r.map((c) => (c === null || c === undefined ? "" : String(c)))), isHeader);
    });
  }
  const text = data.toString("utf8").replace(/^﻿/, "");
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
  return [fromMatrix(filename, parsed.data, isHeader)];
}

function fromMatrix(name: string, matrix: string[][], isHeader?: (cells: string[]) => boolean): Sheet {
  // The header row is the one the caller recognises, looked for near the top. Failing that, the first row with at
  // least two non-empty cells whose cells are mostly words, not amounts (a report's title block comes first).
  const known = isHeader ? matrix.slice(0, 40).findIndex((r) => isHeader(r.map((c) => String(c).trim()))) : -1;
  const headerIdx =
    known >= 0
      ? known
      : matrix.findIndex((r) => {
          const cells = r.map((c) => String(c).trim()).filter(Boolean);
          return cells.length >= 2 && cells.filter((c) => /^[-$(]?[\d,.]+%?\)?$/.test(c)).length < cells.length / 2;
        });
  if (headerIdx < 0) return { name, headers: [], rows: [] };
  const preamble = matrix
    .slice(0, headerIdx)
    .map((r) => r.map((c) => String(c).trim()).filter(Boolean).join(" "))
    .filter(Boolean)
    .join(" | ");
  const rawHeaders = matrix[headerIdx].map((h, i) => (String(h).trim() ? String(h).trim() : `Column ${i + 1}`));
  // De-duplicate repeated headers.
  const seen = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    const n = seen.get(h) ?? 0;
    seen.set(h, n + 1);
    return n ? `${h} (${n + 1})` : h;
  });
  const rows: Record<string, string>[] = [];
  for (const r of matrix.slice(headerIdx + 1)) {
    if (!r.some((c) => String(c).trim())) continue;
    const row: Record<string, string> = {};
    headers.forEach((h, i) => (row[h] = String(r[i] ?? "").trim()));
    rows.push(row);
  }
  return { name, headers, rows, preamble: preamble || undefined };
}

export function toNumber(v: string | undefined): number | undefined {
  if (v === undefined || v === null) return undefined;
  const s = String(v).replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (s === "" || s === "-") return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

/** A date in any of the shapes exports use (2026-01-31, 01/31/2026, 31/01/2026 when unambiguous, Jan 31 2026) as YYYY-MM-DD. */
export function toDate(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const s = v.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const [, a, b] = m;
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    // US order first; a first number over 12 can only be the day.
    const [mo, d] = Number(a) > 12 ? [b, a] : [a, b];
    return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return new Date(t).toISOString().slice(0, 10);
  return undefined;
}

/**
 * One address field, as QuickBooks exports it ("123 Main St\nSuite 4\nSpringfield, IL 62701"),
 * split into its parts. The last line that ends "City, ST 12345" is the city line; a street
 * in front of it on the same line is split off.
 */
export function splitAddress(text: string | undefined): { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string; country?: string } {
  if (!text) return {};
  const lines = text.split(/\r?\n|\s{2,}/).map((l) => l.trim().replace(/,$/, "")).filter(Boolean);
  if (!lines.length) return {};
  const out: { line1?: string; line2?: string; city?: string; state?: string; postalCode?: string; country?: string } = {};
  const cityRe = /^(.+?),?\s+([A-Za-z]{2})\.?\s+(\d{5}(?:-\d{4})?|[A-Z]\d[A-Z] ?\d[A-Z]\d)$/;
  const idx = [...lines].reverse().findIndex((l) => cityRe.test(l));
  const cityAt = idx < 0 ? -1 : lines.length - 1 - idx;
  if (cityAt < 0) {
    out.line1 = lines[0];
    if (lines.length > 1) out.line2 = lines.slice(1).join(", ");
    return out;
  }
  const m = lines[cityAt].match(cityRe)!;
  let city = m[1].trim();
  const before = lines.slice(0, cityAt);
  // "123 Main St, Springfield" on one line: the street is everything before the last comma.
  const comma = city.lastIndexOf(",");
  if (comma > 0) {
    before.push(city.slice(0, comma).trim());
    city = city.slice(comma + 1).trim();
  }
  out.city = city;
  out.state = m[2].toUpperCase();
  out.postalCode = m[3];
  const after = lines.slice(cityAt + 1).join(" ");
  if (after && !/^(us|usa|united states)$/i.test(after)) out.country = after;
  if (before.length) out.line1 = before[0];
  if (before.length > 1) out.line2 = before.slice(1).join(", ");
  return out;
}
