import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  customers,
  employees,
  invoiceLines,
  invoices,
  projectExpenses,
  projectTasks,
  projects,
  quoteLines,
  quotes,
  timeEntries,
  type PROJECT_STATUSES,
} from "@/lib/db/schema";
import { nextNumber } from "@/lib/numbering";
import { audit } from "@/lib/audit";
import { addDays, round4, today } from "@/lib/money";
import { postEvent } from "@/modules/books/service";

export class ProjectError extends Error {}
type Actor = { orgId: string; userId: string };
type Status = (typeof PROJECT_STATUSES)[number];

const round2 = (n: number) => Math.round(n * 100) / 100;

export type ProjectInput = {
  name: string;
  customerId: string;
  billing?: "tm" | "fixed";
  hourlyRate?: number | null;
  budgetAmount?: number | null;
  budgetHours?: number | null;
  expenseMarkupPct?: number | null;
  quoteId?: string | null;
  customerPo?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  notes?: string | null;
  status?: Status;
  tasks?: { name: string; estimatedHours?: number | null }[];
};

async function getProject(db: DbOrTx, orgId: string, id: string) {
  const [p] = await db.select().from(projects).where(and(eq(projects.id, id), eq(projects.orgId, orgId)));
  if (!p) throw new ProjectError("Project not found");
  return p;
}

export async function createProject(db: DbOrTx, actor: Actor, input: ProjectInput) {
  const [cust] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, input.customerId), eq(customers.orgId, actor.orgId)));
  if (!cust) throw new ProjectError("Customer not found");
  const number = await nextNumber(db, actor.orgId, "project");
  const [p] = await db
    .insert(projects)
    .values({
      orgId: actor.orgId,
      number,
      name: input.name.trim(),
      customerId: input.customerId,
      status: input.status ?? "active",
      billing: input.billing ?? "tm",
      hourlyRate: input.hourlyRate ?? 0,
      budgetAmount: input.budgetAmount ?? 0,
      budgetHours: input.budgetHours ?? 0,
      expenseMarkupPct: input.expenseMarkupPct ?? 0,
      quoteId: input.quoteId ?? null,
      customerPo: input.customerPo ?? null,
      managerId: actor.userId,
      startDate: input.startDate ?? today(),
      dueDate: input.dueDate ?? null,
      notes: input.notes ?? null,
    })
    .returning();
  let seq = 1;
  for (const t of input.tasks ?? []) {
    if (!t.name.trim()) continue;
    await db.insert(projectTasks).values({ orgId: actor.orgId, projectId: p.id, seq: seq++, name: t.name.trim(), estimatedHours: t.estimatedHours ?? 0 });
  }
  await audit(db, { ...actor, action: "project.create", entityType: "project", entityId: p.id, data: { number } });
  return p;
}

export async function updateProject(db: DbOrTx, actor: Actor, id: string, patch: Partial<Omit<ProjectInput, "tasks" | "quoteId">>) {
  const p = await getProject(db, actor.orgId, id);
  await db
    .update(projects)
    .set({
      name: patch.name?.trim() || p.name,
      customerId: patch.customerId ?? p.customerId,
      billing: patch.billing ?? p.billing,
      hourlyRate: patch.hourlyRate ?? p.hourlyRate,
      budgetAmount: patch.budgetAmount ?? p.budgetAmount,
      budgetHours: patch.budgetHours ?? p.budgetHours,
      expenseMarkupPct: patch.expenseMarkupPct ?? p.expenseMarkupPct,
      customerPo: patch.customerPo === undefined ? p.customerPo : patch.customerPo,
      startDate: patch.startDate === undefined ? p.startDate : patch.startDate,
      dueDate: patch.dueDate === undefined ? p.dueDate : patch.dueDate,
      notes: patch.notes === undefined ? p.notes : patch.notes,
      updatedAt: new Date(),
    })
    .where(eq(projects.id, p.id));
  await audit(db, { ...actor, action: "project.update", entityType: "project", entityId: p.id });
}

export async function setProjectStatus(db: DbOrTx, actor: Actor, id: string, status: Status) {
  const p = await getProject(db, actor.orgId, id);
  if (status === "complete" || status === "cancelled") {
    // Nothing keeps running on a finished project.
    const running = await db.select({ id: timeEntries.id }).from(timeEntries).where(and(eq(timeEntries.projectId, p.id), isNull(timeEntries.endedAt), sql`${timeEntries.startedAt} is not null`));
    for (const r of running) await stopTimer(db, actor, r.id);
  }
  await db
    .update(projects)
    .set({ status, completedAt: status === "complete" ? new Date() : status === "active" ? null : p.completedAt, updatedAt: new Date() })
    .where(eq(projects.id, p.id));
  await audit(db, { ...actor, action: `project.${status}`, entityType: "project", entityId: p.id });
}

export async function addTask(db: DbOrTx, actor: Actor, input: { projectId: string; name: string; estimatedHours?: number | null; dueDate?: string | null }) {
  const p = await getProject(db, actor.orgId, input.projectId);
  const [last] = await db.select({ seq: sql<number>`coalesce(max(${projectTasks.seq}), 0)`.mapWith(Number) }).from(projectTasks).where(eq(projectTasks.projectId, p.id));
  const [t] = await db
    .insert(projectTasks)
    .values({ orgId: actor.orgId, projectId: p.id, seq: (last?.seq ?? 0) + 1, name: input.name.trim(), estimatedHours: input.estimatedHours ?? 0, dueDate: input.dueDate ?? null })
    .returning();
  return t;
}

export async function toggleTask(db: DbOrTx, actor: Actor, taskId: string) {
  const [t] = await db.select().from(projectTasks).where(and(eq(projectTasks.id, taskId), eq(projectTasks.orgId, actor.orgId)));
  if (!t) throw new ProjectError("Task not found");
  await db.update(projectTasks).set({ done: !t.done, updatedAt: new Date() }).where(eq(projectTasks.id, t.id));
  return t.projectId;
}

export async function deleteTask(db: DbOrTx, actor: Actor, taskId: string) {
  const [t] = await db.select().from(projectTasks).where(and(eq(projectTasks.id, taskId), eq(projectTasks.orgId, actor.orgId)));
  if (!t) throw new ProjectError("Task not found");
  await db.delete(projectTasks).where(eq(projectTasks.id, t.id));
  return t.projectId;
}

/** The rates an hour of this person's time carries on this project, frozen on the entry. */
async function ratesFor(db: DbOrTx, orgId: string, project: typeof projects.$inferSelect, employeeId: string) {
  const [e] = await db.select().from(employees).where(and(eq(employees.id, employeeId), eq(employees.orgId, orgId)));
  if (!e) throw new ProjectError("Employee not found");
  const billRate = Number(project.hourlyRate) > 0 ? Number(project.hourlyRate) : Number(e.billRate);
  return { billRate, costRate: Number(e.hourlyRate), employee: e };
}

export async function logTime(
  db: DbOrTx,
  actor: Actor,
  input: { projectId: string; employeeId: string; workDate?: string; hours: number; taskId?: string | null; billable?: boolean; notes?: string | null; billRate?: number | null },
) {
  const p = await getProject(db, actor.orgId, input.projectId);
  if (p.status === "cancelled" || p.status === "complete") throw new ProjectError(`${p.number} is ${p.status}; reopen it to log time`);
  const hours = round2(Number(input.hours));
  if (!(hours > 0)) throw new ProjectError("Hours must be more than zero");
  if (hours > 24) throw new ProjectError("More than 24 hours in a day");
  const r = await ratesFor(db, actor.orgId, p, input.employeeId);
  const [t] = await db
    .insert(timeEntries)
    .values({
      orgId: actor.orgId,
      projectId: p.id,
      taskId: input.taskId || null,
      employeeId: input.employeeId,
      workDate: input.workDate ?? today(),
      hours,
      billable: input.billable ?? true,
      billRate: input.billRate ?? r.billRate,
      costRate: r.costRate,
      notes: input.notes ?? null,
    })
    .returning();
  if (p.status === "planned") await db.update(projects).set({ status: "active", updatedAt: new Date() }).where(eq(projects.id, p.id));
  return t;
}

export async function startTimer(db: DbOrTx, actor: Actor, input: { projectId: string; employeeId: string; taskId?: string | null; notes?: string | null }) {
  const p = await getProject(db, actor.orgId, input.projectId);
  if (p.status === "cancelled" || p.status === "complete") throw new ProjectError(`${p.number} is ${p.status}; reopen it to log time`);
  const [running] = await db
    .select({ id: timeEntries.id, projectId: timeEntries.projectId })
    .from(timeEntries)
    .where(and(eq(timeEntries.orgId, actor.orgId), eq(timeEntries.employeeId, input.employeeId), isNull(timeEntries.endedAt), sql`${timeEntries.startedAt} is not null`));
  // One timer per person: starting another stops the first.
  if (running) await stopTimer(db, actor, running.id);
  const r = await ratesFor(db, actor.orgId, p, input.employeeId);
  const [t] = await db
    .insert(timeEntries)
    .values({ orgId: actor.orgId, projectId: p.id, taskId: input.taskId || null, employeeId: input.employeeId, workDate: today(), hours: 0, startedAt: new Date(), billable: true, billRate: r.billRate, costRate: r.costRate, notes: input.notes ?? null })
    .returning();
  if (p.status === "planned") await db.update(projects).set({ status: "active", updatedAt: new Date() }).where(eq(projects.id, p.id));
  return t;
}

export async function stopTimer(db: DbOrTx, actor: Actor, entryId: string, at: Date = new Date()) {
  const [t] = await db.select().from(timeEntries).where(and(eq(timeEntries.id, entryId), eq(timeEntries.orgId, actor.orgId)));
  if (!t) throw new ProjectError("Time entry not found");
  if (!t.startedAt || t.endedAt) return t;
  // Round to the nearest six minutes, never below one tenth of an hour.
  const hours = Math.max(0.1, Math.round(((at.getTime() - t.startedAt.getTime()) / 3_600_000) * 10) / 10);
  const [u] = await db.update(timeEntries).set({ endedAt: at, hours, updatedAt: new Date() }).where(eq(timeEntries.id, t.id)).returning();
  return u;
}

export async function deleteTimeEntry(db: DbOrTx, actor: Actor, entryId: string) {
  const [t] = await db.select().from(timeEntries).where(and(eq(timeEntries.id, entryId), eq(timeEntries.orgId, actor.orgId)));
  if (!t) throw new ProjectError("Time entry not found");
  if (t.billed) throw new ProjectError("Billed time cannot be deleted; void the invoice first");
  await db.delete(timeEntries).where(eq(timeEntries.id, t.id));
  return t.projectId;
}

export async function addExpense(db: DbOrTx, actor: Actor, input: { projectId: string; expenseDate?: string; description: string; amount: number; billable?: boolean; notes?: string | null }) {
  const p = await getProject(db, actor.orgId, input.projectId);
  if (!(Number(input.amount) > 0)) throw new ProjectError("Amount must be more than zero");
  const [e] = await db
    .insert(projectExpenses)
    .values({ orgId: actor.orgId, projectId: p.id, expenseDate: input.expenseDate ?? today(), description: input.description.trim(), amount: round2(Number(input.amount)), billable: input.billable ?? true, notes: input.notes ?? null })
    .returning();
  return e;
}

export async function deleteExpense(db: DbOrTx, actor: Actor, expenseId: string) {
  const [e] = await db.select().from(projectExpenses).where(and(eq(projectExpenses.id, expenseId), eq(projectExpenses.orgId, actor.orgId)));
  if (!e) throw new ProjectError("Expense not found");
  if (e.billed) throw new ProjectError("A billed expense cannot be deleted; void the invoice first");
  await db.delete(projectExpenses).where(eq(projectExpenses.id, e.id));
  return e.projectId;
}

/** Billable time and expenses not yet on an invoice. */
export async function unbilled(db: DbOrTx, orgId: string, projectId: string, through?: string) {
  const tConds = [eq(timeEntries.orgId, orgId), eq(timeEntries.projectId, projectId), eq(timeEntries.billable, true), eq(timeEntries.billed, false), sql`${timeEntries.hours} > 0`];
  const eConds = [eq(projectExpenses.orgId, orgId), eq(projectExpenses.projectId, projectId), eq(projectExpenses.billable, true), eq(projectExpenses.billed, false)];
  if (through) {
    tConds.push(lte(timeEntries.workDate, through));
    eConds.push(lte(projectExpenses.expenseDate, through));
  }
  const [time, expenses, [p]] = await Promise.all([
    db
      .select({ t: timeEntries, employeeName: employees.name })
      .from(timeEntries)
      .innerJoin(employees, eq(employees.id, timeEntries.employeeId))
      .where(and(...tConds))
      .orderBy(asc(timeEntries.workDate)),
    db.select().from(projectExpenses).where(and(...eConds)).orderBy(asc(projectExpenses.expenseDate)),
    db.select({ markup: projects.expenseMarkupPct }).from(projects).where(eq(projects.id, projectId)),
  ]);
  const markup = Number(p?.markup ?? 0);
  const timeAmount = round2(time.reduce((s, r) => s + Number(r.t.hours) * Number(r.t.billRate), 0));
  const expenseAmount = round2(expenses.reduce((s, e) => s + Number(e.amount) * (1 + markup / 100), 0));
  return { time, expenses, timeAmount, expenseAmount, total: round2(timeAmount + expenseAmount), hours: round2(time.reduce((s, r) => s + Number(r.t.hours), 0)), markup };
}

/**
 * Bill a project. Time and materials: every unbilled billable hour and
 * expense up to a date, grouped by person and rate. Fixed price: one progress
 * line for the amount given. Either way the invoice posts receivables and
 * revenue like any other.
 */
export async function invoiceProject(
  db: DbOrTx,
  actor: Actor,
  input: { projectId: string; issueDate?: string; through?: string; amount?: number | null; description?: string | null; taxRatePct?: number | null; memo?: string | null },
) {
  const p = await getProject(db, actor.orgId, input.projectId);
  const [cust] = await db.select().from(customers).where(eq(customers.id, p.customerId));
  const issueDate = input.issueDate ?? today();
  const lines: { description: string; qty: number; unitPrice: number; amount: number }[] = [];
  let timeIds: string[] = [];
  let expenseIds: string[] = [];
  if (p.billing === "fixed") {
    const amount = round2(Number(input.amount ?? 0));
    if (!(amount > 0)) throw new ProjectError("Enter the amount to bill on this fixed-price project");
    lines.push({ description: input.description?.trim() || `${p.name}: progress billing`, qty: 1, unitPrice: amount, amount });
  } else {
    const u = await unbilled(db, actor.orgId, p.id, input.through);
    if (!u.time.length && !u.expenses.length) throw new ProjectError("Nothing unbilled on this project");
    const groups = new Map<string, { name: string; rate: number; hours: number }>();
    for (const { t, employeeName } of u.time) {
      const key = `${t.employeeId}:${Number(t.billRate)}`;
      const g = groups.get(key) ?? { name: employeeName, rate: Number(t.billRate), hours: 0 };
      g.hours = round2(g.hours + Number(t.hours));
      groups.set(key, g);
    }
    for (const g of groups.values()) lines.push({ description: `Labor: ${g.name}`, qty: g.hours, unitPrice: g.rate, amount: round2(g.hours * g.rate) });
    for (const e of u.expenses) {
      const amount = round2(Number(e.amount) * (1 + u.markup / 100));
      lines.push({ description: `Expense: ${e.description}`, qty: 1, unitPrice: amount, amount });
    }
    timeIds = u.time.map((r) => r.t.id);
    expenseIds = u.expenses.map((e) => e.id);
  }
  const subtotal = round4(lines.reduce((s, l) => s + l.amount, 0));
  const taxRate = cust?.taxExempt ? 0 : Number(input.taxRatePct ?? 0);
  const tax = round4((subtotal * taxRate) / 100);
  const termsDays = cust?.termsDays ?? 30;
  const number = await nextNumber(db, actor.orgId, "invoice");
  const [inv] = await db
    .insert(invoices)
    .values({
      orgId: actor.orgId,
      number,
      customerId: p.customerId,
      projectId: p.id,
      status: "issued",
      issueDate,
      dueDate: addDays(issueDate, termsDays),
      subtotal,
      taxRatePct: taxRate,
      tax,
      total: round4(subtotal + tax),
      termsDays,
      memo: input.memo ?? `${p.number} ${p.name}${p.customerPo ? ` · PO ${p.customerPo}` : ""}`,
    })
    .returning();
  let n = 1;
  for (const l of lines) await db.insert(invoiceLines).values({ orgId: actor.orgId, invoiceId: inv.id, lineNo: n++, itemId: null, description: l.description, qty: l.qty, unitPrice: l.unitPrice, amount: l.amount });
  if (timeIds.length) await db.update(timeEntries).set({ billed: true, invoiceId: inv.id, updatedAt: new Date() }).where(inArray(timeEntries.id, timeIds));
  if (expenseIds.length) await db.update(projectExpenses).set({ billed: true, invoiceId: inv.id, updatedAt: new Date() }).where(inArray(projectExpenses.id, expenseIds));
  await postEvent(db, { orgId: actor.orgId, event: "sales.invoice", amount: subtotal, date: issueDate, memo: `${inv.number} ${cust?.name ?? ""} · ${p.number}`, sourceType: "invoice", sourceId: inv.id });
  if (tax > 0) await postEvent(db, { orgId: actor.orgId, event: "sales.tax", amount: tax, date: issueDate, memo: `${inv.number} sales tax`, sourceType: "invoice", sourceId: inv.id });
  await audit(db, { ...actor, action: "invoice.issue", entityType: "invoice", entityId: inv.id, data: { projectId: p.id } });
  return inv;
}

/** Voiding a project invoice puts its hours and expenses back on the unbilled list. */
export async function releaseInvoice(db: DbOrTx, invoiceId: string) {
  await db.update(timeEntries).set({ billed: false, invoiceId: null, updatedAt: new Date() }).where(eq(timeEntries.invoiceId, invoiceId));
  await db.update(projectExpenses).set({ billed: false, invoiceId: null, updatedAt: new Date() }).where(eq(projectExpenses.invoiceId, invoiceId));
}

export type ProjectSummary = {
  hours: number;
  billableHours: number;
  laborCost: number;
  expenseCost: number;
  cost: number;
  billed: number;
  unbilled: number;
  /** Billed plus unbilled on time and materials; the share of the price earned by the work done on a fixed price. */
  earned: number;
  margin: number;
  marginPct: number | null;
  budgetUsedPct: number | null;
  hoursUsedPct: number | null;
};

/**
 * What a job has earned so far. Time and materials: what was billed plus what
 * is waiting to be billed. Fixed price: the share of the price that the work
 * done represents (hours against the hour budget), so a deposit does not read
 * as a loss and an overrun shows as the margin shrinking; once the job is
 * closed, what was actually billed.
 */
function earnedSoFar(p: { billing: string; status: string; budgetAmount: unknown; budgetHours: unknown }, hours: number, billed: number, unbilled: number): number {
  if (p.billing !== "fixed") return round2(billed + unbilled);
  const price = Number(p.budgetAmount);
  const budgetHours = Number(p.budgetHours);
  if (p.status === "complete" || p.status === "cancelled" || !(price > 0) || !(budgetHours > 0)) return round2(billed);
  return round2(price * Math.min(1, hours / budgetHours));
}

function summarize(p: { billing: string; status: string; budgetAmount: unknown; budgetHours: unknown; expenseMarkupPct: unknown }, t: { hours: number; billableHours: number; laborCost: number; unbilledTime: number }, e: { cost: number; unbilled: number }, billed: number): ProjectSummary {
  const unbilledAmt = p.billing === "fixed" ? Math.max(0, round2(Number(p.budgetAmount) - billed)) : round2(t.unbilledTime + e.unbilled * (1 + Number(p.expenseMarkupPct) / 100));
  const cost = round2(t.laborCost + e.cost);
  const earned = earnedSoFar(p, t.hours, billed, unbilledAmt);
  const margin = round2(earned - cost);
  const budget = Number(p.budgetAmount);
  return {
    hours: round2(t.hours),
    billableHours: round2(t.billableHours),
    laborCost: round2(t.laborCost),
    expenseCost: round2(e.cost),
    cost,
    billed: round2(billed),
    unbilled: unbilledAmt,
    earned,
    margin,
    marginPct: earned > 0 ? round2((margin / earned) * 100) : null,
    budgetUsedPct: budget > 0 ? round2(((p.billing === "fixed" ? cost : billed + unbilledAmt) / budget) * 100) : null,
    hoursUsedPct: Number(p.budgetHours) > 0 ? round2((t.hours / Number(p.budgetHours)) * 100) : null,
  };
}

async function rollups(db: DbOrTx, orgId: string, projectIds: string[]) {
  if (!projectIds.length) return { time: new Map(), exp: new Map(), billed: new Map() } as { time: Map<string, { hours: number; billableHours: number; laborCost: number; unbilledTime: number }>; exp: Map<string, { cost: number; unbilled: number }>; billed: Map<string, number> };
  const [t, e, b] = await Promise.all([
    db
      .select({
        projectId: timeEntries.projectId,
        hours: sql<number>`coalesce(sum(${timeEntries.hours}), 0)`.mapWith(Number),
        billableHours: sql<number>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.hours} else 0 end), 0)`.mapWith(Number),
        laborCost: sql<number>`coalesce(sum(${timeEntries.hours} * ${timeEntries.costRate}), 0)`.mapWith(Number),
        unbilledTime: sql<number>`coalesce(sum(case when ${timeEntries.billable} and not ${timeEntries.billed} then ${timeEntries.hours} * ${timeEntries.billRate} else 0 end), 0)`.mapWith(Number),
      })
      .from(timeEntries)
      .where(and(eq(timeEntries.orgId, orgId), inArray(timeEntries.projectId, projectIds)))
      .groupBy(timeEntries.projectId),
    db
      .select({
        projectId: projectExpenses.projectId,
        cost: sql<number>`coalesce(sum(${projectExpenses.amount}), 0)`.mapWith(Number),
        unbilled: sql<number>`coalesce(sum(case when ${projectExpenses.billable} and not ${projectExpenses.billed} then ${projectExpenses.amount} else 0 end), 0)`.mapWith(Number),
      })
      .from(projectExpenses)
      .where(and(eq(projectExpenses.orgId, orgId), inArray(projectExpenses.projectId, projectIds)))
      .groupBy(projectExpenses.projectId),
    db
      .select({
        projectId: invoices.projectId,
        billed: sql<number>`coalesce(sum(case when ${invoices.kind} = 'credit_memo' then -${invoices.subtotal} else ${invoices.subtotal} end), 0)`.mapWith(Number),
      })
      .from(invoices)
      .where(and(eq(invoices.orgId, orgId), inArray(invoices.projectId, projectIds), sql`${invoices.status} <> 'void'`))
      .groupBy(invoices.projectId),
  ]);
  return {
    time: new Map(t.map((r) => [r.projectId, r])),
    exp: new Map(e.map((r) => [r.projectId, r])),
    billed: new Map(b.map((r) => [r.projectId as string, r.billed])),
  };
}

const NO_TIME = { hours: 0, billableHours: 0, laborCost: 0, unbilledTime: 0 };
const NO_EXP = { cost: 0, unbilled: 0 };

export async function projectSummary(db: DbOrTx, orgId: string, projectId: string): Promise<ProjectSummary> {
  const p = await getProject(db, orgId, projectId);
  const r = await rollups(db, orgId, [p.id]);
  return summarize(p, r.time.get(p.id) ?? NO_TIME, r.exp.get(p.id) ?? NO_EXP, r.billed.get(p.id) ?? 0);
}

export async function listProjects(db: DbOrTx, orgId: string, filter: { status?: string; q?: string; customerId?: string } = {}) {
  const conds = [eq(projects.orgId, orgId)];
  if (filter.status === "open") conds.push(inArray(projects.status, ["planned", "active", "on_hold"]));
  else if (filter.status) conds.push(eq(projects.status, filter.status as Status));
  if (filter.customerId) conds.push(eq(projects.customerId, filter.customerId));
  if (filter.q) conds.push(or(ilike(projects.number, `%${filter.q}%`), ilike(projects.name, `%${filter.q}%`), ilike(customers.name, `%${filter.q}%`))!);
  const rows = await db
    .select({ p: projects, customerName: customers.name })
    .from(projects)
    .innerJoin(customers, eq(customers.id, projects.customerId))
    .where(and(...conds))
    .orderBy(desc(projects.createdAt));
  const r = await rollups(db, orgId, rows.map((x) => x.p.id));
  return rows.map(({ p, customerName }) => ({ p, customerName, s: summarize(p, r.time.get(p.id) ?? NO_TIME, r.exp.get(p.id) ?? NO_EXP, r.billed.get(p.id) ?? 0) }));
}

/** Time entries in a date range, newest first, for the timesheet. */
export async function timesheet(db: DbOrTx, orgId: string, filter: { from: string; to: string; employeeId?: string }) {
  const conds = [eq(timeEntries.orgId, orgId), gte(timeEntries.workDate, filter.from), lte(timeEntries.workDate, filter.to)];
  if (filter.employeeId) conds.push(eq(timeEntries.employeeId, filter.employeeId));
  return db
    .select({ t: timeEntries, employeeName: employees.name, projectNumber: projects.number, projectName: projects.name })
    .from(timeEntries)
    .innerJoin(employees, eq(employees.id, timeEntries.employeeId))
    .innerJoin(projects, eq(projects.id, timeEntries.projectId))
    .where(and(...conds))
    .orderBy(desc(timeEntries.workDate), desc(timeEntries.createdAt));
}

export async function runningTimers(db: DbOrTx, orgId: string) {
  return db
    .select({ t: timeEntries, employeeName: employees.name, projectNumber: projects.number, projectName: projects.name })
    .from(timeEntries)
    .innerJoin(employees, eq(employees.id, timeEntries.employeeId))
    .innerJoin(projects, eq(projects.id, timeEntries.projectId))
    .where(and(eq(timeEntries.orgId, orgId), isNull(timeEntries.endedAt), sql`${timeEntries.startedAt} is not null`))
    .orderBy(asc(timeEntries.startedAt));
}

/** A won quote becomes a project: budget from the quote total, one task per line. */
export async function projectFromQuote(db: DbOrTx, actor: Actor, quoteId: string, input: { billing?: "tm" | "fixed"; customerPo?: string | null; dueDate?: string | null } = {}) {
  const [q] = await db.select().from(quotes).where(and(eq(quotes.id, quoteId), eq(quotes.orgId, actor.orgId)));
  if (!q) throw new ProjectError("Quote not found");
  if (q.status === "accepted") throw new ProjectError(`${q.number} was already accepted`);
  const lines = await db.select().from(quoteLines).where(eq(quoteLines.quoteId, q.id)).orderBy(asc(quoteLines.lineNo));
  const p = await createProject(db, actor, {
    name: lines[0]?.description ? `${lines[0].description}${lines.length > 1 ? ` (+${lines.length - 1})` : ""}` : `Project from ${q.number}`,
    customerId: q.customerId,
    billing: input.billing ?? "fixed",
    budgetAmount: Number(q.subtotal),
    quoteId: q.id,
    customerPo: input.customerPo ?? null,
    dueDate: input.dueDate ?? null,
    notes: q.notes,
    tasks: lines.map((l) => ({ name: l.description })),
  });
  await db.update(quotes).set({ status: "accepted", updatedAt: new Date() }).where(eq(quotes.id, q.id));
  if (q.leadId) {
    const { leads } = await import("@/lib/db/schema");
    await db.update(leads).set({ stage: "won", customerId: q.customerId, updatedAt: new Date() }).where(eq(leads.id, q.leadId));
  }
  await audit(db, { ...actor, action: "quote.accepted", entityType: "quote", entityId: q.id, data: { projectId: p.id } });
  return p;
}

/** Remove a project nothing has happened on. */
export async function deleteProject(db: DbOrTx, actor: Actor, id: string) {
  const p = await getProject(db, actor.orgId, id);
  const [[t], [e], [i]] = await Promise.all([
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(timeEntries).where(eq(timeEntries.projectId, p.id)),
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(projectExpenses).where(eq(projectExpenses.projectId, p.id)),
    db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(invoices).where(eq(invoices.projectId, p.id)),
  ]);
  if (t?.n || e?.n || i?.n) throw new ProjectError(`${p.number} has time, expenses or invoices on it. Mark it complete or cancelled instead of deleting`);
  await db.delete(projects).where(eq(projects.id, p.id));
  await audit(db, { ...actor, action: "project.delete", entityType: "project", entityId: p.id, data: { number: p.number } });
  return p;
}
