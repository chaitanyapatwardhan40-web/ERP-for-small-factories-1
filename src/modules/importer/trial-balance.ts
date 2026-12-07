import { and, eq, gt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { ACCOUNT_SUBTYPES, accounts, invoices, vendorBills, type AccountSubtype } from "@/lib/db/schema";
import { normalizeCode, normalizeName, similarity } from "@/lib/similar";
import type { Mapping } from "./mapping";
import { toNumber } from "./parse";

type AccountType = "asset" | "liability" | "equity" | "revenue" | "expense";
type Account = typeof accounts.$inferSelect;

export type TbTarget =
  | { kind: "existing"; id: string; label: string }
  | { kind: "new"; name: string; code: string; type: AccountType; subtype: AccountSubtype; label: string }
  | { kind: "skip"; why: string };

export type TbLine = { row: number; account: string; code?: string; debit: number; credit: number; target: TbTarget; auto: TbTarget };

export type TbPlan = { lines: TbLine[]; debits: number; credits: number; difference: number; skippedAr: boolean; skippedAp: boolean };

const get = (row: Record<string, string>, mapping: Mapping, key: string) => {
  const h = mapping[key];
  return h ? row[h]?.trim() || undefined : undefined;
};

/** What kind of account a name describes, by the words in it. */
export function guessAccount(name: string): { type: AccountType; subtype: AccountSubtype } {
  const n = name.toLowerCase();
  const is = (re: RegExp) => re.test(n);
  if (is(/receivable|a\/r\b|debtors/)) return { type: "asset", subtype: "accounts_receivable" };
  if (is(/sales tax|gst|hst|vat|tax payable|tax collected/)) return { type: "liability", subtype: "sales_tax_payable" };
  if (is(/payroll|wages|salar/) && is(/payable|accrued|liabilit|withh/)) return { type: "liability", subtype: "accrued_payroll" };
  if (is(/payable|a\/p\b|creditors/)) return { type: "liability", subtype: "accounts_payable" };
  if (is(/cash|bank|checking|chequing|savings|petty|undeposited|money market/)) return { type: "asset", subtype: "cash" };
  if (is(/work in pro|\bwip\b/)) return { type: "asset", subtype: "wip" };
  if (is(/inventory|stock on hand|merchandise/)) return { type: "asset", subtype: "inventory" };
  if (is(/equipment|machinery|vehicle|furniture|computer|fixed asset|accumulated dep|building|leasehold|tooling|property/)) return { type: "asset", subtype: "fixed_assets" };
  if (is(/opening balance/)) return { type: "equity", subtype: "opening_balance" };
  if (is(/retained/)) return { type: "equity", subtype: "retained_earnings" };
  if (is(/owner|capital|equity|draw|distribution|contribution|member|shareholder|common stock|partner/)) return { type: "equity", subtype: "owner_equity" };
  if (is(/cost of goods|cogs|cost of sales|materials purchased|purchases/)) return { type: "expense", subtype: "cogs" };
  if (is(/scrap/)) return { type: "expense", subtype: "scrap_expense" };
  if (is(/payroll|wages|salar/)) return { type: "expense", subtype: "payroll_expense" };
  if (is(/loan|note payable|credit card|line of credit|deferred|accrued|liabilit|due to|mortgage/)) return { type: "liability", subtype: "other" };
  if (is(/sales|revenue|income|fees earned|service fees|billings|interest earned/) && !is(/expense|cost/)) return { type: "revenue", subtype: "revenue" };
  if (is(/prepaid|deposit|due from|investment|asset|receivable|security/)) return { type: "asset", subtype: "other" };
  return { type: "expense", subtype: "operating_expense" };
}

/** Subtypes with one account each; a trial balance line for one of them goes to that account. */
const ONE_PER_SUBTYPE = new Set<AccountSubtype>(["cash", "accounts_receivable", "accounts_payable", "inventory", "wip", "sales_tax_payable", "accrued_payroll", "owner_equity", "retained_earnings", "revenue", "cogs", "opening_balance", "scrap_expense", "labor_absorbed", "overhead_absorbed", "inventory_adjustment"]);

const RANGE: Record<AccountType, [number, number]> = { asset: [1000, 1999], liability: [2000, 2999], equity: [3000, 3999], revenue: [4000, 4999], expense: [6000, 6999] };

function nextCode(type: AccountType, taken: Set<string>): string {
  const [lo, hi] = RANGE[type];
  const used = [...taken].map(Number).filter((n) => n >= lo && n <= hi);
  let code = used.length ? Math.max(...used) + 10 : lo;
  while (taken.has(String(code)) && code < hi) code += 1;
  return String(Math.min(code, hi));
}

const label = (a: { code: string; name: string }) => `${a.code} ${a.name}`;

/**
 * Match every trial-balance line to an account here. Matching order: the
 * account number, then the exact name, then a close name, then a subtype the
 * chart has one account for; anything else becomes a new account in the
 * right range of the chart.
 */
export async function planTrialBalance(db: DbOrTx, orgId: string, mapping: Mapping, rows: Record<string, string>[], opts: { targets?: Record<number, string>; skipArAp?: boolean } = {}): Promise<TbPlan> {
  const chart = await db.select().from(accounts).where(and(eq(accounts.orgId, orgId), eq(accounts.active, true)));
  const taken = new Set(chart.map((a) => a.code));
  const bySubtype = new Map<AccountSubtype, Account[]>();
  for (const a of chart) bySubtype.set(a.subtype, [...(bySubtype.get(a.subtype) ?? []), a]);
  let skipAr = opts.skipArAp;
  let skipAp = opts.skipArAp;
  if (skipAr === undefined) {
    const [inv] = await db.select({ n: sql<number>`count(*)::int` }).from(invoices).where(and(eq(invoices.orgId, orgId), eq(invoices.status, "issued"), gt(invoices.total, 0)));
    const [bill] = await db.select({ n: sql<number>`count(*)::int` }).from(vendorBills).where(and(eq(vendorBills.orgId, orgId), eq(vendorBills.status, "approved")));
    skipAr = (inv?.n ?? 0) > 0;
    skipAp = (bill?.n ?? 0) > 0;
  }
  const lines: TbLine[] = [];
  const newCodes = new Set<string>();
  rows.forEach((row, i) => {
    const account = get(row, mapping, "account") ?? "";
    const code = get(row, mapping, "code");
    let debit = toNumber(get(row, mapping, "debit")) ?? 0;
    let credit = toNumber(get(row, mapping, "credit")) ?? 0;
    const balance = toNumber(get(row, mapping, "balance"));
    if (!account && !code) return;
    if (/^(total|totals|grand total)\b/i.test(account)) return;
    // The best existing account for this line.
    const guess = guessAccount(account);
    let existing: Account | undefined;
    if (code) existing = chart.find((a) => normalizeCode(a.code) === normalizeCode(code));
    if (!existing && account) existing = chart.find((a) => normalizeName(a.name) === normalizeName(account));
    if (!existing && account) {
      const scored = chart.map((a) => ({ a, s: similarity(a.name, account) })).filter((x) => x.s >= 0.8).sort((x, y) => y.s - x.s);
      existing = scored[0]?.a;
    }
    if (!existing && ONE_PER_SUBTYPE.has(guess.subtype)) existing = bySubtype.get(guess.subtype)?.[0];
    const type = existing?.type ?? guess.type;
    if (balance !== undefined && !debit && !credit) {
      // A signed balance column: debit-normal accounts carry positives as debits, the rest as credits.
      const debitNormal = type === "asset" || type === "expense";
      const asDebit = debitNormal === balance >= 0;
      if (asDebit) debit = Math.abs(balance);
      else credit = Math.abs(balance);
    }
    if (debit < 0) {
      credit += -debit;
      debit = 0;
    }
    if (credit < 0) {
      debit += -credit;
      credit = 0;
    }
    let auto: TbTarget;
    if (!debit && !credit) auto = { kind: "skip", why: "no amount" };
    else if (existing && existing.subtype === "accounts_receivable" && skipAr) auto = { kind: "skip", why: "receivables come from the open invoices you imported" };
    else if (existing && existing.subtype === "accounts_payable" && skipAp) auto = { kind: "skip", why: "payables come from the open bills you imported" };
    else if (existing) auto = { kind: "existing", id: existing.id, label: label(existing) };
    else {
      let newCode = code && !taken.has(code) && !newCodes.has(code) && /^\d{3,6}$/.test(code) ? code : nextCode(guess.type, new Set([...taken, ...newCodes]));
      if (newCodes.has(newCode)) newCode = nextCode(guess.type, new Set([...taken, ...newCodes]));
      newCodes.add(newCode);
      auto = { kind: "new", name: account || `Account ${code}`, code: newCode, type: guess.type, subtype: guess.subtype, label: `new: ${newCode} ${account || code} (${guess.type})` };
    }
    let target = auto;
    const chosen = opts.targets?.[i];
    if (chosen === "skip") target = { kind: "skip", why: "skipped" };
    else if (chosen === "new" && auto.kind !== "new") {
      const newCode = nextCode(guess.type, new Set([...taken, ...newCodes]));
      newCodes.add(newCode);
      target = { kind: "new", name: account || `Account ${code}`, code: newCode, type: guess.type, subtype: guess.subtype, label: `new: ${newCode} ${account} (${guess.type})` };
    } else if (chosen && chosen !== "new" && chosen !== "auto") {
      const a = chart.find((x) => x.id === chosen);
      if (a) target = { kind: "existing", id: a.id, label: label(a) };
    }
    lines.push({ row: i, account, code, debit, credit, target, auto });
  });
  const posted = lines.filter((l) => l.target.kind !== "skip");
  const debits = Math.round(posted.reduce((s, l) => s + l.debit, 0) * 100) / 100;
  const credits = Math.round(posted.reduce((s, l) => s + l.credit, 0) * 100) / 100;
  return { lines, debits, credits, difference: Math.round((debits - credits) * 100) / 100, skippedAr: !!skipAr, skippedAp: !!skipAp };
}

export const SUBTYPE_LABELS: Record<AccountSubtype, string> = Object.fromEntries(ACCOUNT_SUBTYPES.map((s) => [s, s.replace(/_/g, " ")])) as Record<AccountSubtype, string>;
