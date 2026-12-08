import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  accounts,
  customers,
  employees,
  items,
  journalEntries,
  journalLines,
  laborEntries,
  projectExpenses,
  projects,
  purchaseOrders,
  receipts,
  timeEntries,
  workOrderOperations,
  workOrders,
} from "@/lib/db/schema";
import { round2, round4 } from "@/lib/money";

/**
 * Work in process, job by job, and work not yet billed, project by project.
 *
 * Jobs: every line on the Work in Process account is traced back to the job
 * it came from (material issued or returned, labour, outside processing,
 * overhead, the finished units leaving for stock, scrap), so the jobs add up
 * to the account. Anything posted to it by hand shows as not tied to a job.
 *
 * Projects: billable hours and expenses not on an invoice yet, at what they
 * cost and at what they will bill. They are not in the ledger until billed.
 */

export const WIP_PARTS = ["material", "labor", "outside", "overhead", "finished", "scrap", "other"] as const;
export type WipPart = (typeof WIP_PARTS)[number];

const PART_OF: Record<string, WipPart> = {
  "production.issue": "material",
  "production.return": "material",
  "production.labor": "labor",
  "production.outside": "outside",
  "production.overhead": "overhead",
  "production.complete": "finished",
  "production.scrap": "scrap",
};

export const PART_LABEL: Record<WipPart, string> = {
  material: "Material",
  labor: "Labour",
  outside: "Outside processing",
  overhead: "Overhead",
  finished: "Finished to stock",
  scrap: "Scrap",
  other: "Other",
};

export type WipLine = { id: string; entryId: string; number: string; date: string; event: string | null; part: WipPart; memo: string | null; amount: number; woId: string | null };

/** Lines on the Work in Process account, each with the job it belongs to (null when none). */
export async function wipLines(db: DbOrTx, orgId: string, opts: { to?: string } = {}): Promise<WipLine[]> {
  const wip = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.orgId, orgId), eq(accounts.subtype, "wip")));
  if (!wip.length) return [];
  const rows = await db
    .select({
      id: journalLines.id,
      entryId: journalEntries.id,
      number: journalEntries.number,
      date: journalEntries.entryDate,
      event: journalEntries.event,
      memo: journalEntries.memo,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      debit: journalLines.debit,
      credit: journalLines.credit,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(
      and(
        eq(journalLines.orgId, orgId),
        inArray(
          journalLines.accountId,
          wip.map((a) => a.id),
        ),
        opts.to ? sql`${journalEntries.entryDate} <= ${opts.to}` : undefined,
      ),
    )
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.number));
  // Labour is posted against the clock entry and outside processing against the receipt: find their jobs.
  const laborIds = [...new Set(rows.filter((r) => r.sourceType === "labor" && r.sourceId).map((r) => r.sourceId as string))];
  const receiptIds = [...new Set(rows.filter((r) => r.sourceType === "receipt" && r.sourceId).map((r) => r.sourceId as string))];
  const [labor, recs] = await Promise.all([
    laborIds.length
      ? db
          .select({ id: laborEntries.id, woId: workOrderOperations.workOrderId })
          .from(laborEntries)
          .innerJoin(workOrderOperations, eq(workOrderOperations.id, laborEntries.workOrderOperationId))
          .where(inArray(laborEntries.id, laborIds))
      : Promise.resolve([]),
    receiptIds.length
      ? db.select({ id: receipts.id, woId: purchaseOrders.workOrderId }).from(receipts).innerJoin(purchaseOrders, eq(purchaseOrders.id, receipts.poId)).where(inArray(receipts.id, receiptIds))
      : Promise.resolve([]),
  ]);
  const laborWo = new Map(labor.map((l) => [l.id, l.woId]));
  const receiptWo = new Map(recs.map((r) => [r.id, r.woId]));
  return rows.map((r) => {
    const woId =
      r.sourceType === "wo" ? r.sourceId : r.sourceType === "labor" ? (laborWo.get(r.sourceId ?? "") ?? null) : r.sourceType === "receipt" ? (receiptWo.get(r.sourceId ?? "") ?? null) : null;
    return {
      id: r.id,
      entryId: r.entryId,
      number: r.number,
      date: r.date,
      event: r.event,
      part: (r.event && PART_OF[r.event]) || "other",
      memo: r.memo,
      amount: round4(Number(r.debit) - Number(r.credit)),
      woId,
    };
  });
}

export type WipJob = {
  woId: string;
  number: string;
  sku: string;
  itemName: string;
  status: string;
  qty: number;
  qtyComplete: number;
  parts: Record<WipPart, number>;
  balance: number;
  lastDate: string;
};

/** Work in process by job: what went in, what came out, what is left. Jobs that net to zero are left out unless asked for. */
export async function wipByJob(db: DbOrTx, orgId: string, opts: { to?: string; all?: boolean } = {}) {
  const lines = await wipLines(db, orgId, opts);
  const by = new Map<string, { parts: Record<WipPart, number>; balance: number; lastDate: string }>();
  let loose = 0;
  for (const l of lines) {
    if (!l.woId) {
      loose += l.amount;
      continue;
    }
    const e = by.get(l.woId) ?? { parts: Object.fromEntries(WIP_PARTS.map((p) => [p, 0])) as Record<WipPart, number>, balance: 0, lastDate: "" };
    e.parts[l.part] = round4(e.parts[l.part] + l.amount);
    e.balance = round4(e.balance + l.amount);
    if (l.date > e.lastDate) e.lastDate = l.date;
    by.set(l.woId, e);
  }
  const ids = [...by.keys()];
  const wos = ids.length
    ? await db
        .select({ id: workOrders.id, number: workOrders.number, status: workOrders.status, qty: workOrders.qty, qtyComplete: workOrders.qtyComplete, sku: items.sku, itemName: items.name })
        .from(workOrders)
        .innerJoin(items, eq(items.id, workOrders.itemId))
        .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.id, ids)))
    : [];
  const jobs: WipJob[] = wos
    .map((w) => {
      const e = by.get(w.id)!;
      return {
        woId: w.id,
        number: w.number,
        sku: w.sku,
        itemName: w.itemName,
        status: w.status,
        qty: Number(w.qty),
        qtyComplete: Number(w.qtyComplete),
        parts: e.parts,
        balance: e.balance,
        lastDate: e.lastDate,
      };
    })
    .filter((j) => opts.all || Math.abs(j.balance) >= 0.005)
    .sort((a, b) => b.balance - a.balance || a.number.localeCompare(b.number));
  const total = round4(lines.reduce((s, l) => s + l.amount, 0));
  return { jobs, notTied: round4(loose), total, jobsTotal: round4(jobs.reduce((s, j) => s + j.balance, 0)) };
}

/** One job's lines on the Work in Process account, oldest first, with the running balance. */
export async function wipLedgerForJob(db: DbOrTx, orgId: string, woId: string) {
  const lines = (await wipLines(db, orgId)).filter((l) => l.woId === woId);
  let run = 0;
  return lines.map((l) => {
    run = round4(run + l.amount);
    return { ...l, balance: run };
  });
}

export type UnbilledProject = {
  projectId: string;
  number: string;
  name: string;
  customer: string;
  status: string;
  billing: string;
  hours: number;
  timeCost: number;
  timeBill: number;
  expenseCost: number;
  expenseBill: number;
  cost: number;
  bill: number;
  oldest: string | null;
};

/** Billable work not on an invoice yet, per project: hours and expenses at cost and at what they bill. */
export async function unbilledByProject(db: DbOrTx, orgId: string): Promise<UnbilledProject[]> {
  const [t, e] = await Promise.all([
    db
      .select({
        projectId: timeEntries.projectId,
        hours: sql<number>`coalesce(sum(${timeEntries.hours}), 0)`.mapWith(Number),
        cost: sql<number>`coalesce(sum(${timeEntries.hours} * ${timeEntries.costRate}), 0)`.mapWith(Number),
        bill: sql<number>`coalesce(sum(${timeEntries.hours} * ${timeEntries.billRate}), 0)`.mapWith(Number),
        oldest: sql<string | null>`min(${timeEntries.workDate})`,
      })
      .from(timeEntries)
      .where(and(eq(timeEntries.orgId, orgId), eq(timeEntries.billable, true), eq(timeEntries.billed, false), sql`${timeEntries.hours} > 0`))
      .groupBy(timeEntries.projectId),
    db
      .select({
        projectId: projectExpenses.projectId,
        cost: sql<number>`coalesce(sum(${projectExpenses.amount}), 0)`.mapWith(Number),
        oldest: sql<string | null>`min(${projectExpenses.expenseDate})`,
      })
      .from(projectExpenses)
      .where(and(eq(projectExpenses.orgId, orgId), eq(projectExpenses.billable, true), eq(projectExpenses.billed, false)))
      .groupBy(projectExpenses.projectId),
  ]);
  const ids = [...new Set([...t.map((r) => r.projectId), ...e.map((r) => r.projectId)])];
  if (!ids.length) return [];
  const ps = await db
    .select({ p: projects, customer: customers.name })
    .from(projects)
    .innerJoin(customers, eq(customers.id, projects.customerId))
    .where(and(eq(projects.orgId, orgId), inArray(projects.id, ids)));
  return ps
    .map(({ p, customer }) => {
      const time = t.find((r) => r.projectId === p.id);
      const exp = e.find((r) => r.projectId === p.id);
      const markup = Number(p.expenseMarkupPct) / 100;
      const timeCost = round2(time?.cost ?? 0);
      // A fixed price bills by progress, not by the hour: its hours are cost only.
      const timeBill = p.billing === "fixed" ? 0 : round2(time?.bill ?? 0);
      const expenseCost = round2(exp?.cost ?? 0);
      const expenseBill = p.billing === "fixed" ? 0 : round2((exp?.cost ?? 0) * (1 + markup));
      const dates = [time?.oldest, exp?.oldest].filter((d): d is string => !!d).sort();
      return {
        projectId: p.id,
        number: p.number,
        name: p.name,
        customer,
        status: p.status,
        billing: p.billing,
        hours: round2(time?.hours ?? 0),
        timeCost,
        timeBill,
        expenseCost,
        expenseBill,
        cost: round2(timeCost + expenseCost),
        bill: round2(timeBill + expenseBill),
        oldest: dates[0] ?? null,
      };
    })
    .sort((a, b) => b.bill - a.bill || b.cost - a.cost);
}

/** One project's unbilled entries, oldest first. */
export async function unbilledLedgerForProject(db: DbOrTx, orgId: string, projectId: string) {
  const [[p], time, exp] = await Promise.all([
    db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId))),
    db
      .select({ t: timeEntries, who: employees.name })
      .from(timeEntries)
      .innerJoin(employees, eq(employees.id, timeEntries.employeeId))
      .where(and(eq(timeEntries.orgId, orgId), eq(timeEntries.projectId, projectId), eq(timeEntries.billable, true), eq(timeEntries.billed, false), sql`${timeEntries.hours} > 0`))
      .orderBy(asc(timeEntries.workDate)),
    db
      .select()
      .from(projectExpenses)
      .where(and(eq(projectExpenses.orgId, orgId), eq(projectExpenses.projectId, projectId), eq(projectExpenses.billable, true), eq(projectExpenses.billed, false)))
      .orderBy(asc(projectExpenses.expenseDate)),
  ]);
  if (!p) return null;
  const fixed = p.billing === "fixed";
  const markup = Number(p.expenseMarkupPct) / 100;
  const rows = [
    ...time.map(({ t, who }) => ({
      id: t.id,
      date: t.workDate,
      what: `${who}, ${Number(t.hours)} h${t.notes ? ` · ${t.notes}` : ""}`,
      kind: "time" as const,
      cost: round2(Number(t.hours) * Number(t.costRate)),
      bill: fixed ? 0 : round2(Number(t.hours) * Number(t.billRate)),
    })),
    ...exp.map((x) => ({ id: x.id, date: x.expenseDate, what: x.description, kind: "expense" as const, cost: round2(Number(x.amount)), bill: fixed ? 0 : round2(Number(x.amount) * (1 + markup)) })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  return { project: p, rows };
}
