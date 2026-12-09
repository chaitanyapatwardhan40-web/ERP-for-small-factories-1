import { and, eq, isNotNull, ne, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { billing, dailySales, invoices, orgs, type OrgSettings } from "@/lib/db/schema";
import { isDemo } from "@/lib/env";
import { editionFor, isEdition, type Edition } from "@/lib/editions";
import { modesOf } from "@/lib/modes";
import { fmtDate, today } from "@/lib/money";

export const TRIAL_DAYS = 30;
/** After a failed card payment the company stays open this long while Stripe retries. */
export const PAST_DUE_GRACE_DAYS = 14;
const DAY = 86_400_000;

export type BillingRow = typeof billing.$inferSelect;

/**
 * Where a company stands: its version, and whether it is open (paying, in its
 * trial, paid outside Kitwise, given free months) or read-only because the
 * trial or the payments stopped. Sample companies and the demo are always
 * open and are not held to a version; a practice copy follows its company.
 */
export type Access = {
  edition: Edition | null;
  status: BillingRow["status"] | "sample";
  state: "ok" | "trial" | "locked";
  trialEndsAt: Date | null;
  daysLeft: number | null;
  /** Why the company is read-only, in a sentence; null when open. */
  why: string | null;
  /** A warning to show while still open: a failed payment, a cancellation, the end of free months. */
  note: string | null;
  practiceOf: string | null;
  row: BillingRow | null;
};

const SAMPLE: Access = { edition: null, status: "sample", state: "ok", trialEndsAt: null, daysLeft: null, why: null, note: null, practiceOf: null, row: null };

export async function billingRow(db: DbOrTx, orgId: string): Promise<BillingRow | null> {
  const [row] = await db.select().from(billing).where(eq(billing.orgId, orgId));
  return row ?? null;
}

/**
 * The billing row, made on first sight for a company that has none (one set
 * up before versions existed): a fresh trial from today on the smallest
 * version that keeps every part it uses.
 */
export async function ensureBilling(db: DbOrTx, orgId: string, settings?: OrgSettings): Promise<BillingRow> {
  const had = await billingRow(db, orgId);
  if (had) return had;
  const s = settings ?? (await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId)))[0]?.settings ?? {};
  const edition = isEdition(s.edition) ? s.edition : editionFor(modesOf({ ...s, edition: undefined }));
  await db.insert(billing).values({ orgId, edition, status: "trialing", trialEndsAt: new Date(Date.now() + TRIAL_DAYS * DAY) }).onConflictDoNothing();
  if (s.edition !== edition) {
    await db.update(orgs).set({ settings: sql`${orgs.settings} || ${JSON.stringify({ edition })}::jsonb`, updatedAt: new Date() }).where(eq(orgs.id, orgId));
  }
  return (await billingRow(db, orgId))!;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** The state of one billing row on a date. Pure, so the rules can be tested on their own. */
export function stateOf(row: BillingRow, now: Date = new Date()): Pick<Access, "state" | "why" | "note" | "daysLeft"> {
  const t = day(now);
  if (row.compUntil && row.compUntil >= t) return { state: "ok", why: null, note: `Free until ${fmtDate(row.compUntil)}.`, daysLeft: null };
  switch (row.status) {
    case "manual":
      if (!row.manualUntil || row.manualUntil >= t) return { state: "ok", why: null, note: null, daysLeft: null };
      return { state: "locked", why: `The arrangement for this company ran to ${fmtDate(row.manualUntil)}.`, note: null, daysLeft: null };
    case "active":
      return { state: "ok", why: null, note: row.cancelAtPeriodEnd && row.currentPeriodEnd ? `The subscription ends on ${fmtDate(day(row.currentPeriodEnd))}.` : null, daysLeft: null };
    case "trialing": {
      const left = Math.ceil((row.trialEndsAt.getTime() - now.getTime()) / DAY);
      if (row.stripeSubscriptionId) return { state: "ok", why: null, note: null, daysLeft: Math.max(0, left) };
      if (left > 0) return { state: "trial", why: null, note: null, daysLeft: left };
      return { state: "locked", why: `The ${TRIAL_DAYS}-day trial ended on ${fmtDate(day(row.trialEndsAt))}.`, note: null, daysLeft: 0 };
    }
    case "past_due": {
      const since = row.pastDueSince ?? now;
      const until = new Date(since.getTime() + PAST_DUE_GRACE_DAYS * DAY);
      if (until > now) return { state: "ok", why: null, note: `The last card payment failed. Update the card before ${fmtDate(day(until))} to keep working.`, daysLeft: null };
      return { state: "locked", why: `The card payment failed on ${fmtDate(day(since))} and was not paid since.`, note: null, daysLeft: null };
    }
    case "canceled":
      if (row.currentPeriodEnd && row.currentPeriodEnd > now) return { state: "ok", why: null, note: `The subscription ends on ${fmtDate(day(row.currentPeriodEnd))}.`, daysLeft: null };
      return { state: "locked", why: row.currentPeriodEnd ? `The subscription ended on ${fmtDate(day(row.currentPeriodEnd))}.` : "The subscription ended.", note: null, daysLeft: null };
  }
}

export async function accessFor(db: DbOrTx, orgId: string, settings?: OrgSettings | null, depth = 0): Promise<Access> {
  const s = settings ?? (await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId)))[0]?.settings;
  if (isDemo() || !s || s.demoBuiltOn) return SAMPLE;
  if (s.practiceOf && depth === 0) {
    const source = await accessFor(db, s.practiceOf, null, 1);
    return { ...source, practiceOf: s.practiceOf };
  }
  const row = await ensureBilling(db, orgId, s);
  const st = stateOf(row);
  return { edition: row.edition, status: row.status, state: st.state, trialEndsAt: row.trialEndsAt, daysLeft: st.daysLeft, why: st.why, note: st.note, practiceOf: null, row };
}

/**
 * Running on Kitwise: the first invoice billed from a shipment or a project,
 * or the first day of counter sales. Imported opening invoices do not count.
 */
export async function goLiveDate(db: DbOrTx, orgId: string): Promise<Date | null> {
  const [inv] = await db
    .select({ at: sql<Date | null>`min(${invoices.createdAt})` })
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), ne(invoices.status, "void"), or(isNotNull(invoices.shipmentId), isNotNull(invoices.projectId))));
  const [sale] = await db
    .select({ at: sql<Date | null>`min(${dailySales.createdAt})` })
    .from(dailySales)
    .where(and(eq(dailySales.orgId, orgId), eq(dailySales.status, "posted")));
  const dates = [inv?.at, sale?.at].filter(Boolean).map((d) => new Date(d as Date));
  return dates.length ? new Date(Math.min(...dates.map((d) => d.getTime()))) : null;
}

/** The day by which a company must be running for the go-live guarantee not to apply: 30 days after it signed up. */
export function goLiveDeadline(orgCreatedAt: Date): Date {
  return new Date(orgCreatedAt.getTime() + TRIAL_DAYS * DAY);
}

export { today };
