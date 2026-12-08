import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { accounts, customerPayments, customers, invoices, journalEntries, journalLines, orgs, vendorBills, vendorPayments, vendors } from "@/lib/db/schema";
import { round4 } from "@/lib/money";

/**
 * The accountant's export: the month's journal in the shape QuickBooks Online
 * or Xero import, with each of our accounts named as theirs. Summary is one
 * journal for the period with a line per account (and per customer or vendor
 * on receivables and payables, which QuickBooks insists on); detail is every
 * entry as its own journal. Amounts are rounded to cents with any rounding
 * left on the largest line, so every journal still balances.
 */
export type AccountantFormat = "qbo" | "xero" | "csv";
export const ACCOUNTANT_FORMATS: { id: AccountantFormat; name: string }[] = [
  { id: "qbo", name: "QuickBooks Online" },
  { id: "xero", name: "Xero" },
  { id: "csv", name: "Plain CSV" },
];

export type ExportLine = {
  journal: string;
  date: string;
  memo: string;
  accountId: string;
  code: string;
  account: string;
  subtype: string;
  debit: number;
  credit: number;
  description: string | null;
  party: string | null;
};

const PARTY_SUBTYPES = new Set(["accounts_receivable", "accounts_payable"]);

/** Every journal line in the range, with the customer or vendor behind receivable and payable lines. */
export async function periodLines(db: DbOrTx, orgId: string, from: string, to: string): Promise<ExportLine[]> {
  const rows = await db
    .select({
      entryId: journalEntries.id,
      number: journalEntries.number,
      date: journalEntries.entryDate,
      memo: journalEntries.memo,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      accountId: accounts.id,
      code: accounts.code,
      account: accounts.name,
      subtype: accounts.subtype,
      debit: journalLines.debit,
      credit: journalLines.credit,
      lineMemo: journalLines.memo,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalEntries.orgId, orgId), gte(journalEntries.entryDate, from), lte(journalEntries.entryDate, to)))
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.number), asc(accounts.code));
  const ids = (type: string) => [...new Set(rows.filter((r) => r.sourceType === type && r.sourceId).map((r) => r.sourceId as string))];
  const parties = new Map<string, string>();
  const put = (list: { id: string; name: string }[]) => list.forEach((r) => parties.set(r.id, r.name));
  if (ids("invoice").length) put(await db.select({ id: invoices.id, name: customers.name }).from(invoices).innerJoin(customers, eq(customers.id, invoices.customerId)).where(inArray(invoices.id, ids("invoice"))));
  if (ids("customer_payment").length)
    put(await db.select({ id: customerPayments.id, name: customers.name }).from(customerPayments).innerJoin(customers, eq(customers.id, customerPayments.customerId)).where(inArray(customerPayments.id, ids("customer_payment"))));
  if (ids("bill").length) put(await db.select({ id: vendorBills.id, name: vendors.name }).from(vendorBills).innerJoin(vendors, eq(vendors.id, vendorBills.vendorId)).where(inArray(vendorBills.id, ids("bill"))));
  if (ids("vendor_payment").length)
    put(await db.select({ id: vendorPayments.id, name: vendors.name }).from(vendorPayments).innerJoin(vendors, eq(vendors.id, vendorPayments.vendorId)).where(inArray(vendorPayments.id, ids("vendor_payment"))));
  return rows.map((r) => ({
    journal: r.number,
    date: r.date,
    memo: r.memo ?? "",
    accountId: r.accountId,
    code: r.code,
    account: r.account,
    subtype: r.subtype,
    debit: Number(r.debit),
    credit: Number(r.credit),
    description: r.lineMemo,
    party: PARTY_SUBTYPES.has(r.subtype) && r.sourceId ? (parties.get(r.sourceId) ?? null) : null,
  }));
}

/** One journal for the period: a line per account, split by customer or vendor on receivables and payables. */
export function summarize(lines: ExportLine[], from: string, to: string): ExportLine[] {
  const journal = `KW-${to.slice(0, 7)}`;
  const memo = `Kitwise ${from} to ${to}`;
  const groups = new Map<string, ExportLine>();
  for (const l of lines) {
    const key = `${l.accountId}|${PARTY_SUBTYPES.has(l.subtype) ? (l.party ?? "") : ""}`;
    const g = groups.get(key) ?? { ...l, journal, date: to, memo, debit: 0, credit: 0, description: null, party: PARTY_SUBTYPES.has(l.subtype) ? l.party : null };
    g.debit += l.debit - l.credit;
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => {
      const net = round4(g.debit);
      return { ...g, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
    })
    .filter((g) => g.debit !== 0 || g.credit !== 0)
    .sort((a, b) => a.code.localeCompare(b.code) || (a.party ?? "").localeCompare(b.party ?? ""));
}

/** Round each journal's lines to cents and leave any leftover cent on its largest line, so each still balances. */
export function toCents(lines: ExportLine[]): ExportLine[] {
  const out = lines.map((l) => ({ ...l, debit: Math.round(l.debit * 100) / 100, credit: Math.round(l.credit * 100) / 100 }));
  const byJournal = new Map<string, ExportLine[]>();
  for (const l of out) byJournal.set(l.journal, [...(byJournal.get(l.journal) ?? []), l]);
  for (const group of byJournal.values()) {
    const diff = Math.round((group.reduce((s, l) => s + l.debit - l.credit, 0) + Number.EPSILON) * 100) / 100;
    if (diff === 0) continue;
    const largest = group.reduce((a, b) => (Math.max(b.debit, b.credit) > Math.max(a.debit, a.credit) ? b : a));
    if (largest.debit > 0) largest.debit = Math.round((largest.debit - diff) * 100) / 100;
    else largest.credit = Math.round((largest.credit + diff) * 100) / 100;
  }
  return out.filter((l) => l.debit !== 0 || l.credit !== 0);
}

const csvCell = (v: string | number | null | undefined) => {
  if (v === null || v === undefined) return "";
  const s = typeof v === "number" ? v.toFixed(2) : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: (string | number | null | undefined)[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

const us = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** QuickBooks Online's journal entry import: lines with the same Journal No. become one entry. */
export function quickbooksCsv(lines: ExportLine[], map: Record<string, string>) {
  return csv([
    ["Journal No.", "Journal Date", "Account Name", "Debits", "Credits", "Description", "Name"],
    ...lines.map((l) => [l.journal, us(l.date), map[l.accountId]?.trim() || l.account, l.debit || null, l.credit || null, l.description || l.memo, l.party]),
  ]);
}

/** Xero's manual journal import: a positive amount is a debit, lines with the same narration and date make one journal. */
export function xeroCsv(lines: ExportLine[], map: Record<string, string>, opts: { taxRate: string; dayFirst: boolean }) {
  return csv([
    ["*Narration", "*Date", "Description", "*AccountCode", "*TaxRate", "*Amount", "TrackingName1", "TrackingOption1", "TrackingName2", "TrackingOption2"],
    ...lines.map((l) => [
      `${l.journal} ${l.memo}`.trim(),
      opts.dayFirst ? dmy(l.date) : us(l.date),
      [l.description, l.party].filter(Boolean).join(" · ") || l.memo,
      map[l.accountId]?.trim() || l.code,
      opts.taxRate,
      Math.round((l.debit - l.credit) * 100) / 100,
      null,
      null,
      null,
      null,
    ]),
  ]);
}

export function plainCsv(lines: ExportLine[]) {
  return csv([["Journal", "Date", "Memo", "Account code", "Account", "Debit", "Credit", "Description", "Customer or vendor"], ...lines.map((l) => [l.journal, l.date, l.memo, l.code, l.account, l.debit || null, l.credit || null, l.description, l.party])]);
}

/** The tax rate Xero expects on journal lines that carry no tax, by the company's currency. */
export function defaultXeroTaxRate(currency: string | undefined) {
  return ({ GBP: "No VAT", AUD: "BAS Excluded", NZD: "No GST", ZAR: "No VAT", EUR: "No VAT" } as Record<string, string>)[currency ?? "USD"] ?? "Tax Exempt";
}

export type AccountantExport = { filename: string; body: string; lines: number; journals: number; debits: number; unmapped: { code: string; account: string }[] };

export async function accountantExport(db: DbOrTx, orgId: string, opts: { from: string; to: string; format: AccountantFormat; detail?: boolean }): Promise<AccountantExport> {
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const settings = org?.settings.accountantExport ?? {};
  const map = settings.map ?? {};
  const raw = await periodLines(db, orgId, opts.from, opts.to);
  const lines = toCents(opts.detail ? raw : summarize(raw, opts.from, opts.to));
  const currency = org?.settings.currency ?? "USD";
  const body =
    opts.format === "qbo"
      ? quickbooksCsv(lines, map)
      : opts.format === "xero"
        ? xeroCsv(lines, map, { taxRate: settings.xeroTaxRate || defaultXeroTaxRate(currency), dayFirst: currency !== "USD" && currency !== "CAD" })
        : plainCsv(lines);
  const seen = new Map(lines.map((l) => [l.accountId, l]));
  return {
    filename: `journal-${opts.from}-to-${opts.to}-${opts.format}${opts.detail ? "-detail" : ""}.csv`,
    body,
    lines: lines.length,
    journals: new Set(lines.map((l) => l.journal)).size,
    debits: Math.round(lines.reduce((s, l) => s + l.debit, 0) * 100) / 100,
    unmapped: opts.format === "csv" ? [] : [...seen.values()].filter((l) => !map[l.accountId]?.trim()).map((l) => ({ code: l.code, account: l.account })),
  };
}
