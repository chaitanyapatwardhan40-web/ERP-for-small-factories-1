import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, employees, invoices, items, vendorBills, vendors, workCenters } from "@/lib/db/schema";
import { normalizeCode, normalizeName, similarity, ALIKE } from "@/lib/similar";
import { ENTITIES, type EntityKind, type Mapping } from "./mapping";
import { toDate, toNumber } from "./parse";
import { collectOpenDocuments, get, PartyIndex, termsDays } from "./service";
import { planTrialBalance, type TbPlan } from "./trial-balance";

export type Preview = {
  /** Rows that will create a record, update one that exists, or be skipped. */
  counts: { create: number; update: number; skip: number; bad: number };
  /** Rows that cannot load as they are, with the reason. */
  problems: { row: number; text: string }[];
  /** Keys that appear more than once in the file. */
  duplicatesInFile: string[];
  /** Rows that look like a record already on file under another code or name. */
  similar: { row: number; value: string; match: string }[];
  /** The trial balance plan, when that is the kind. */
  tb?: TbPlan;
  /** Open documents found, when that is the kind. */
  docs?: { count: number; total: number; newParties: number };
};

const NUMERIC: Record<string, string[]> = {
  customers: ["termsDays", "creditLimit"],
  vendors: ["leadTimeDays"],
  items: ["standardCost", "salesPrice", "reorderPoint", "reorderQty", "leadTimeDays", "batchSize", "purchaseFactor", "onHand"],
  bom: ["qty", "scrapPct"],
  work_centers: ["hourlyRate", "capacityHoursPerDay"],
  stock: ["qty", "unitCost"],
  employees: ["hourlyRate", "billRate"],
  prices: ["unitPrice", "minQty"],
};

const DATES: Record<string, string[]> = { prices: ["validFrom", "validTo"], open_invoices: ["date", "dueDate"], open_bills: ["date", "dueDate"] };

/**
 * What an import would do, before it does it: counts, the rows that cannot
 * load, duplicates inside the file, and rows that look like records already
 * on file under a different code or spelling.
 */
export async function previewImport(db: DbOrTx, orgId: string, kind: EntityKind, mapping: Mapping, rows: Record<string, string>[]): Promise<Preview> {
  const out: Preview = { counts: { create: 0, update: 0, skip: 0, bad: 0 }, problems: [], duplicatesInFile: [], similar: [] };
  const def = ENTITIES[kind];
  const missing = def.fields.filter((f) => f.required && !mapping[f.key]);
  if (missing.length) return out;

  if (kind === "trial_balance") {
    out.tb = await planTrialBalance(db, orgId, mapping, rows);
    for (const l of out.tb.lines) {
      if (l.target.kind === "skip") out.counts.skip++;
      else if (l.target.kind === "new") out.counts.create++;
      else out.counts.update++;
    }
    out.counts.skip += rows.length - out.tb.lines.length;
    return out;
  }

  if (kind === "open_invoices" || kind === "open_bills") {
    const { docs, skipped } = collectOpenDocuments(kind, mapping, rows);
    out.counts.skip = skipped;
    const index = await PartyIndex.load(db, orgId, kind === "open_invoices" ? "customer" : "vendor");
    const seen = new Set<string>();
    let newParties = 0;
    const existingNumbers = new Set(
      kind === "open_invoices"
        ? (await db.select({ n: invoices.number }).from(invoices).where(eq(invoices.orgId, orgId))).map((r) => r.n)
        : (await db.select({ n: vendorBills.vendorRef }).from(vendorBills).where(eq(vendorBills.orgId, orgId))).map((r) => r.n ?? ""),
    );
    for (const d of docs) {
      if (d.amount <= 0) {
        out.counts.skip++;
        out.problems.push({ row: d.rows[0] + 1, text: `${d.number}: open amount is ${d.amount}; credits and zero balances are not brought in.` });
        continue;
      }
      if (existingNumbers.has(d.number)) {
        out.counts.skip++;
        out.problems.push({ row: d.rows[0] + 1, text: `${d.number} is already on file; it will be skipped.` });
        continue;
      }
      if (!index.find(d.party)) {
        const key = normalizeName(d.party);
        if (!seen.has(key)) {
          seen.add(key);
          newParties++;
        }
      }
      out.counts.create++;
    }
    out.docs = { count: docs.length, total: Math.round(docs.reduce((s, d) => s + (d.amount > 0 ? d.amount : 0), 0) * 100) / 100, newParties };
    return out;
  }

  // Keys on file, for update-or-create and for near matches.
  const onFile = new Map<string, string>();
  const names: { key: string; label: string }[] = [];
  if (kind === "customers" || kind === "vendors") {
    const table = kind === "customers" ? customers : vendors;
    for (const r of await db.select({ code: table.code, name: table.name }).from(table).where(eq(table.orgId, orgId))) {
      onFile.set(`code:${normalizeCode(r.code)}`, `${r.code} ${r.name}`);
      onFile.set(`name:${normalizeName(r.name)}`, `${r.code} ${r.name}`);
      names.push({ key: r.name, label: `${r.code} ${r.name}` });
    }
  } else if (kind === "items" || kind === "stock" || kind === "prices") {
    for (const r of await db.select({ sku: items.sku, name: items.name }).from(items).where(eq(items.orgId, orgId))) {
      onFile.set(`sku:${r.sku}`, `${r.sku} ${r.name}`);
      onFile.set(`code:${normalizeCode(r.sku)}`, `${r.sku} ${r.name}`);
      names.push({ key: r.name, label: `${r.sku} ${r.name}` });
    }
  } else if (kind === "work_centers") {
    for (const r of await db.select({ code: workCenters.code }).from(workCenters).where(and(eq(workCenters.orgId, orgId)))) onFile.set(`code:${normalizeCode(r.code)}`, r.code);
  } else if (kind === "employees") {
    for (const r of await db.select({ name: employees.name }).from(employees).where(eq(employees.orgId, orgId))) onFile.set(`name:${normalizeName(r.name)}`, r.name);
  }

  const seenKeys = new Map<string, number>();
  rows.forEach((row, i) => {
    const n = i + 1;
    const problems: string[] = [];
    for (const f of def.fields) if (f.required && !get(row, mapping, f.key)) problems.push(`no ${f.label.toLowerCase()}`);
    for (const key of NUMERIC[kind] ?? []) {
      const v = get(row, mapping, key);
      if (!v) continue;
      const ok = key === "termsDays" ? termsDays(v) !== undefined : toNumber(v) !== undefined;
      if (!ok) problems.push(`${def.fields.find((f) => f.key === key)?.label ?? key} "${v}" is not a number`);
    }
    for (const key of DATES[kind] ?? []) {
      const v = get(row, mapping, key);
      if (v && !toDate(v)) problems.push(`${def.fields.find((f) => f.key === key)?.label ?? key} "${v}" is not a date`);
    }
    if (kind === "items" && !get(row, mapping, "sku") && get(row, mapping, "name")) problems.length = 0; // the name stands in for the SKU
    if (problems.length) {
      out.counts.bad++;
      out.problems.push({ row: n, text: problems.join("; ") });
      return;
    }
    // The key this row is matched on.
    let key: string | undefined;
    let value = "";
    if (kind === "customers" || kind === "vendors") {
      const code = get(row, mapping, "code");
      const name = get(row, mapping, "name") ?? "";
      value = name;
      key = code ? `code:${normalizeCode(code)}` : `name:${normalizeName(name)}`;
    } else if (kind === "items") {
      const sku = get(row, mapping, "sku") ?? get(row, mapping, "name") ?? "";
      value = sku;
      key = `sku:${sku}`;
    } else if (kind === "work_centers") {
      value = get(row, mapping, "code") ?? "";
      key = `code:${normalizeCode(value)}`;
    } else if (kind === "employees") {
      value = get(row, mapping, "name") ?? "";
      key = `name:${normalizeName(value)}`;
    } else if (kind === "bom") {
      value = `${get(row, mapping, "parentSku")} / ${get(row, mapping, "componentSku")}`;
      key = `bom:${value}`;
    } else if (kind === "stock") {
      const sku = get(row, mapping, "sku") ?? "";
      value = sku;
      if (!onFile.has(`sku:${sku}`)) {
        out.counts.bad++;
        out.problems.push({ row: n, text: `${sku} is not on file; import items first` });
        return;
      }
      out.counts.create++;
      return;
    } else if (kind === "prices") {
      const sku = get(row, mapping, "sku") ?? "";
      value = sku;
      if (!onFile.has(`sku:${sku}`)) {
        out.counts.bad++;
        out.problems.push({ row: n, text: `${sku} is not on file; import items first` });
        return;
      }
      key = `price:${sku}|${get(row, mapping, "customer") ?? ""}|${get(row, mapping, "minQty") ?? "0"}`;
    }
    if (key) {
      const first = seenKeys.get(key);
      if (first !== undefined) {
        if (!out.duplicatesInFile.includes(value)) out.duplicatesInFile.push(value);
        out.counts.skip++;
        out.problems.push({ row: n, text: `${value} is also on row ${first}; the later row wins.` });
        return;
      }
      seenKeys.set(key, n);
    }
    if (key && onFile.has(key)) {
      out.counts.update++;
      return;
    }
    // Not on file by key: is it on file under another spelling?
    if (kind === "customers" || kind === "vendors" || kind === "items") {
      const name = get(row, mapping, "name") ?? "";
      const code = kind === "items" ? normalizeCode(get(row, mapping, "sku")) : "";
      let match: string | undefined;
      if (code) match = onFile.get(`code:${code}`);
      if (!match && normalizeName(name).length >= 4) {
        let best = 0;
        for (const c of names) {
          const s = similarity(c.key, name);
          if (s >= ALIKE && s > best) {
            best = s;
            match = c.label;
          }
        }
      }
      if (match && out.similar.length < 40) out.similar.push({ row: n, value: value || name, match });
    }
    out.counts.create++;
  });
  return out;
}
