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

/**
 * Retail mode: a day's sales entered once (the till's end-of-day summary), not
 * a point of sale. Posts revenue, tax and cash, and consumes the recipes sold.
 */
export const dailySales = pgTable(
  "daily_sales",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    number: text("number").notNull(),
    saleDate: date("sale_date").notNull(),
    status: text("status", { enum: ["draft", "posted", "void"] }).notNull().default("draft"),
    subtotal: money("subtotal").notNull().default(0),
    taxRatePct: pct("tax_rate_pct").notNull().default(0),
    tax: money("tax").notNull().default(0),
    total: money("total").notNull().default(0),
    cash: money("cash").notNull().default(0),
    card: money("card").notNull().default(0),
    other: money("other").notNull().default(0),
    /** Till count against expected cash; positive = over. */
    cashVariance: money("cash_variance").notNull().default(0),
    cogs: money("cogs").notNull().default(0),
    postedAt: ts("posted_at"),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("daily_sales_org_number").on(t.orgId, t.number), index("daily_sales_date").on(t.orgId, t.saleDate)],
);

export const dailySaleLines = pgTable(
  "daily_sale_lines",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    saleId: uuid("sale_id")
      .notNull()
      .references(() => dailySales.id, { onDelete: "cascade" }),
    lineNo: integer("line_no").notNull().default(1),
    itemId: uuid("item_id"),
    description: text("description").notNull(),
    qty: qty("qty").notNull().default(1),
    unitPrice: money("unit_price").notNull().default(0),
    amount: money("amount").notNull().default(0),
    cost: money("cost").notNull().default(0),
  },
  (t) => [index("daily_sale_lines_sale").on(t.saleId)],
);
