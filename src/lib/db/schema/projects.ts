import { boolean, date, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { base, money, pct, qty, ts } from "./_shared";
import { orgs, users } from "./platform";
import { customers } from "./parties";
import { quotes } from "./sales";
import { employees } from "./production";
import { invoices } from "./books";

/**
 * Serve mode: a project is to a service firm or contractor what a work order
 * is to a shop. Time and expenses accrue to it and are billed from it.
 */
export const PROJECT_STATUSES = ["planned", "active", "on_hold", "complete", "cancelled"] as const;
export const PROJECT_BILLING = ["tm", "fixed"] as const;

export const projects = pgTable(
  "projects",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    number: text("number").notNull(),
    name: text("name").notNull(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id),
    status: text("status", { enum: PROJECT_STATUSES }).notNull().default("planned"),
    /** Time and materials, or a fixed price billed in progress amounts. */
    billing: text("billing", { enum: PROJECT_BILLING }).notNull().default("tm"),
    /** Default bill rate per hour for time on this project (0 = the employee's own). */
    hourlyRate: money("hourly_rate").notNull().default(0),
    budgetAmount: money("budget_amount").notNull().default(0),
    budgetHours: qty("budget_hours").notNull().default(0),
    /** Percent added to expenses when they are billed on. */
    expenseMarkupPct: pct("expense_markup_pct").notNull().default(0),
    quoteId: uuid("quote_id").references(() => quotes.id, { onDelete: "set null" }),
    customerPo: text("customer_po"),
    managerId: uuid("manager_id").references(() => users.id, { onDelete: "set null" }),
    startDate: date("start_date"),
    dueDate: date("due_date"),
    completedAt: ts("completed_at"),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("projects_org_number").on(t.orgId, t.number), index("projects_status").on(t.orgId, t.status)],
);

export const projectTasks = pgTable(
  "project_tasks",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull().default(1),
    name: text("name").notNull(),
    done: boolean("done").notNull().default(false),
    estimatedHours: qty("estimated_hours").notNull().default(0),
    dueDate: date("due_date"),
    notes: text("notes"),
  },
  (t) => [index("project_tasks_project").on(t.projectId)],
);

/** Hours on a project, by a person, on a day; a running timer is an entry with no end. */
export const timeEntries = pgTable(
  "time_entries",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => projectTasks.id, { onDelete: "set null" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id),
    workDate: date("work_date").notNull(),
    hours: qty("hours").notNull().default(0),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
    billable: boolean("billable").notNull().default(true),
    /** What the customer pays per hour and what the hour costs us, frozen when logged. */
    billRate: money("bill_rate").notNull().default(0),
    costRate: money("cost_rate").notNull().default(0),
    billed: boolean("billed").notNull().default(false),
    invoiceId: uuid("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
    notes: text("notes"),
  },
  (t) => [index("time_entries_project").on(t.projectId), index("time_entries_employee").on(t.employeeId, t.workDate)],
);

export const projectExpenses = pgTable(
  "project_expenses",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    expenseDate: date("expense_date").notNull(),
    description: text("description").notNull(),
    amount: money("amount").notNull().default(0),
    billable: boolean("billable").notNull().default(true),
    billed: boolean("billed").notNull().default(false),
    invoiceId: uuid("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
    notes: text("notes"),
  },
  (t) => [index("project_expenses_project").on(t.projectId)],
);
