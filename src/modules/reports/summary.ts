import { and, between, eq, inArray, ne, notInArray, sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  customerPayments,
  customers,
  dailySaleLines,
  dailySales,
  employees,
  invoiceLines,
  invoices,
  items,
  laborEntries,
  projects,
  salesOrderLines,
  salesOrders,
  timeEntries,
  vendorBillLines,
  vendorBills,
  vendors,
} from "@/lib/db/schema";
import { round2, today } from "@/lib/money";
import { BY_WORDS, MEASURE_WORDS, isTime, periodRange, specHref, specTitle, type By, type SummarySpec } from "./summary-spec";
import type { Export } from "./export";

/**
 * Number questions: one measure summed by one thing over a period, with the
 * working shown, in words and as the query that ran. Read-only; the same
 * answer for the assistant, the summary page, a view pinned to Today and the
 * email that sends it.
 */
export type SummaryRow = { key: string; label: string; value: number; count: number; href?: string };
export type Summary = {
  spec: SummarySpec;
  title: string;
  from: string;
  to: string;
  unit: "$" | "h";
  rows: SummaryRow[];
  /** What is past the top twelve, in one row. */
  other: { names: number; value: number; count: number } | null;
  total: number;
  /** Documents (or entries) counted. */
  count: number;
  how: string;
  sql: string;
  /** The list screen with the same documents, where there is one. */
  list: string | null;
  href: string;
};

const TOP = 12;

/** The query as it ran, with its values in place, for showing. */
function shown(q: { toSQL(): { sql: string; params: unknown[] } }): string {
  const { sql: text, params } = q.toSQL();
  return text
    .replace(/\$(\d+)/g, (_, i) => {
      const v = params[Number(i) - 1];
      return typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
    })
    .replace(/ (from|inner join|left join|where|group by|order by|limit) /g, "\n$1 ");
}

type Agg = { key: string | null; label: string | null; value: number; count: number };

/** Rows from two queries as one: the same key adds up. */
function merge(rows: Agg[]): Agg[] {
  const out = new Map<string, Agg>();
  for (const r of rows) {
    const k = r.key ?? "";
    const m = out.get(k);
    out.set(k, m ? { ...m, value: m.value + r.value, count: m.count + r.count } : { ...r });
  }
  return [...out.values()];
}

function bucket(by: By, col: SQL | unknown) {
  return by === "month" ? sql<string>`to_char(date_trunc('month', ${col}), 'YYYY-MM')` : sql<string>`to_char(date_trunc('week', ${col}), 'YYYY-MM-DD')`;
}

/** Every month or week of the period, so an empty one shows as nothing rather than not at all. */
function buckets(by: By, from: string, to: string): string[] {
  const out: string[] = [];
  if (by === "month") {
    let [y, m] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))];
    const end = to.slice(0, 7);
    while (`${y}-${String(m).padStart(2, "0")}` <= end) {
      out.push(`${y}-${String(m).padStart(2, "0")}`);
      [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
    }
  } else {
    const d = new Date(`${from}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    while (d.toISOString().slice(0, 10) <= to) {
      out.push(d.toISOString().slice(0, 10));
      d.setUTCDate(d.getUTCDate() + 7);
    }
  }
  return out;
}

function bucketLabel(by: By, key: string, spansYears: boolean): string {
  const d = new Date(`${by === "month" ? `${key}-01` : key}T12:00:00Z`);
  return by === "month"
    ? d.toLocaleDateString("en-US", { month: "short", ...(spansYears ? { year: "2-digit" } : {}), timeZone: "UTC" })
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export async function summarize(db: DbOrTx, orgId: string, spec: SummarySpec, asOf = today()): Promise<Summary> {
  const { from, to } = periodRange(spec.period, asOf);
  const { by, measure } = spec;
  let rows: Agg[] = [];
  let queries: string[] = [];
  let how = "";
  let list: string | null = null;
  let docs = 0;
  let hrefOf: ((key: string) => string | undefined) | null = null;

  if (measure === "sales") {
    const sign = sql`case when ${invoices.kind} = 'credit_memo' then -1 else 1 end`;
    const where = and(eq(invoices.orgId, orgId), inArray(invoices.status, ["issued", "paid"]), between(invoices.issueDate, from, to));
    let q;
    if (by === "item") {
      q = db
        .select({ key: sql<string | null>`${items.id}::text`, label: sql<string | null>`${items.sku} || ' ' || ${items.name}`, value: sql<number>`coalesce(sum(${sign} * ${invoiceLines.amount}), 0)`.mapWith(Number), count: sql<number>`count(distinct ${invoices.id})`.mapWith(Number) })
        .from(invoiceLines)
        .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
        .leftJoin(items, eq(items.id, invoiceLines.itemId))
        .where(where)
        .groupBy(items.id, items.sku, items.name);
    } else {
      const key = by === "customer" ? sql<string>`${customers.id}::text` : by === "rep" ? sql<string>`coalesce(nullif(${salesOrders.salesRep}, ''), nullif(${customers.salesRep}, ''), 'No rep')` : bucket(by, invoices.issueDate);
      const label = by === "customer" ? sql<string>`${customers.name}` : key;
      q = db
        .select({ key, label, value: sql<number>`coalesce(sum(${sign} * ${invoices.subtotal}), 0)`.mapWith(Number), count: sql<number>`count(*)`.mapWith(Number) })
        .from(invoices)
        .innerJoin(customers, eq(customers.id, invoices.customerId))
        .leftJoin(salesOrders, eq(salesOrders.id, invoices.orderId))
        .where(where)
        .groupBy(sql`1, 2`);
    }
    rows = await q;
    queries = [shown(q)];
    const [n] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(invoices).where(where);
    docs = n.n;
    // A shop or café also sells over the counter: each day's sales from the till.
    const dw = and(eq(dailySales.orgId, orgId), eq(dailySales.status, "posted"), between(dailySales.saleDate, from, to));
    const [days] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(dailySales).where(dw);
    if (days.n > 0) {
      const cq =
        by === "item"
          ? db
              .select({ key: sql<string | null>`${items.id}::text`, label: sql<string | null>`${items.sku} || ' ' || ${items.name}`, value: sql<number>`coalesce(sum(${dailySaleLines.amount}), 0)`.mapWith(Number), count: sql<number>`count(distinct ${dailySales.id})`.mapWith(Number) })
              .from(dailySaleLines)
              .innerJoin(dailySales, eq(dailySales.id, dailySaleLines.saleId))
              .leftJoin(items, eq(items.id, dailySaleLines.itemId))
              .where(dw)
              .groupBy(items.id, items.sku, items.name)
          : isTime(by)
            ? db
                .select({ key: bucket(by, dailySales.saleDate), label: bucket(by, dailySales.saleDate), value: sql<number>`coalesce(sum(${dailySales.subtotal}), 0)`.mapWith(Number), count: sql<number>`count(*)`.mapWith(Number) })
                .from(dailySales)
                .where(dw)
                .groupBy(sql`1, 2`)
            : db
                .select({ key: sql<string>`'counter'`, label: sql<string>`'Counter sales'`, value: sql<number>`coalesce(sum(${dailySales.subtotal}), 0)`.mapWith(Number), count: sql<number>`count(*)`.mapWith(Number) })
                .from(dailySales)
                .where(dw)
                .groupBy(sql`1, 2`);
      rows = merge([...rows, ...(await cq)]);
      queries.push(shown(cq));
      docs += days.n;
    }
    how = `The ${by === "item" ? "line amounts" : "line totals"} of invoices dated ${range(from, to)}, before tax and freight${days.n ? `, and the ${days.n === 1 ? "day" : `${days.n} days`} of counter sales entered from the till` : ""}. Credit memos count against them; drafts and void invoices are left out.`;
    list = days.n && !n.n ? "/sales" : "/invoices";
    if (by === "customer") hrefOf = (k) => (k === "counter" ? "/sales" : `/customers/${k}`);
    if (by === "item") hrefOf = (k) => `/items/${k}`;
  } else if (measure === "orders") {
    const where = and(eq(salesOrders.orgId, orgId), notInArray(salesOrders.status, ["draft", "cancelled"]), between(salesOrders.orderDate, from, to));
    let q;
    if (by === "item") {
      q = db
        .select({
          key: sql<string | null>`${items.id}::text`,
          label: sql<string | null>`${items.sku} || ' ' || ${items.name}`,
          value: sql<number>`coalesce(sum((${salesOrderLines.qty} - ${salesOrderLines.qtyCancelled}) * ${salesOrderLines.unitPrice} * (1 - ${salesOrderLines.discountPct} / 100)), 0)`.mapWith(Number),
          count: sql<number>`count(distinct ${salesOrders.id})`.mapWith(Number),
        })
        .from(salesOrderLines)
        .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
        .innerJoin(items, eq(items.id, salesOrderLines.itemId))
        .where(where)
        .groupBy(items.id, items.sku, items.name);
    } else {
      const key = by === "customer" ? sql<string>`${customers.id}::text` : by === "rep" ? sql<string>`coalesce(nullif(${salesOrders.salesRep}, ''), nullif(${customers.salesRep}, ''), 'No rep')` : bucket(by, salesOrders.orderDate);
      const label = by === "customer" ? sql<string>`${customers.name}` : key;
      q = db
        .select({ key, label, value: sql<number>`coalesce(sum(${salesOrders.subtotal}), 0)`.mapWith(Number), count: sql<number>`count(*)`.mapWith(Number) })
        .from(salesOrders)
        .innerJoin(customers, eq(customers.id, salesOrders.customerId))
        .where(where)
        .groupBy(sql`1, 2`);
    }
    rows = await q;
    queries = [shown(q)];
    const [n] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(salesOrders).where(where);
    docs = n.n;
    how = `The value of sales orders dated ${range(from, to)}, after line discounts and less anything cancelled. Drafts and cancelled orders are left out.`;
    list = "/orders";
    if (by === "customer") hrefOf = (k) => `/customers/${k}`;
    if (by === "item") hrefOf = (k) => `/items/${k}`;
  } else if (measure === "purchases") {
    const where = and(eq(vendorBills.orgId, orgId), ne(vendorBills.status, "void"), between(vendorBills.billDate, from, to));
    let q;
    if (by === "item") {
      q = db
        .select({ key: sql<string | null>`${items.id}::text`, label: sql<string | null>`${items.sku} || ' ' || ${items.name}`, value: sql<number>`coalesce(sum(${vendorBillLines.amount}), 0)`.mapWith(Number), count: sql<number>`count(distinct ${vendorBills.id})`.mapWith(Number) })
        .from(vendorBillLines)
        .innerJoin(vendorBills, eq(vendorBills.id, vendorBillLines.billId))
        .leftJoin(items, eq(items.id, vendorBillLines.itemId))
        .where(where)
        .groupBy(items.id, items.sku, items.name);
    } else {
      const key = by === "vendor" ? sql<string>`${vendors.id}::text` : bucket(by, vendorBills.billDate);
      const label = by === "vendor" ? sql<string>`${vendors.name}` : key;
      q = db
        .select({ key, label, value: sql<number>`coalesce(sum(${vendorBills.subtotal}), 0)`.mapWith(Number), count: sql<number>`count(*)`.mapWith(Number) })
        .from(vendorBills)
        .innerJoin(vendors, eq(vendors.id, vendorBills.vendorId))
        .where(where)
        .groupBy(sql`1, 2`);
    }
    rows = await q;
    queries = [shown(q)];
    const [n] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(vendorBills).where(where);
    docs = n.n;
    how = `The line totals of vendor bills dated ${range(from, to)}, before tax and freight${by === "item" ? "; lines with no product (rent, services) show as one row" : ""}. Void bills are left out.`;
    list = "/bills";
    if (by === "vendor") hrefOf = (k) => `/vendors/${k}`;
    if (by === "item") hrefOf = (k) => `/items/${k}`;
  } else if (measure === "payments") {
    const where = and(eq(customerPayments.orgId, orgId), between(customerPayments.paidAt, from, to));
    const key = by === "customer" ? sql<string>`${customers.id}::text` : bucket(by, customerPayments.paidAt);
    const label = by === "customer" ? sql<string>`${customers.name}` : key;
    const q = db
      .select({ key, label, value: sql<number>`coalesce(sum(${customerPayments.amount}), 0)`.mapWith(Number), count: sql<number>`count(*)`.mapWith(Number) })
      .from(customerPayments)
      .innerJoin(customers, eq(customers.id, customerPayments.customerId))
      .where(where)
      .groupBy(sql`1, 2`);
    rows = await q;
    queries = [shown(q)];
    docs = rows.reduce((n, r) => n + r.count, 0);
    how = `Payments from customers dated ${range(from, to)}, as received, whether or not yet applied to an invoice.`;
    list = "/invoices";
    if (by === "customer") hrefOf = (k) => `/customers/${k}`;
  } else {
    // Hours: time on projects, and time on the shop floor clocked against work orders.
    const tw = and(eq(timeEntries.orgId, orgId), between(timeEntries.workDate, from, to));
    const tKey = by === "project" ? sql<string>`${projects.id}::text` : by === "person" ? sql<string>`${employees.id}::text` : by === "customer" ? sql<string>`${customers.id}::text` : bucket(by, timeEntries.workDate);
    const tLabel = by === "project" ? sql<string>`${projects.number} || ' ' || ${projects.name}` : by === "person" ? sql<string>`${employees.name}` : by === "customer" ? sql<string>`${customers.name}` : tKey;
    const tq = db
      .select({ key: tKey, label: tLabel, value: sql<number>`coalesce(sum(${timeEntries.hours}), 0)`.mapWith(Number), count: sql<number>`count(*)`.mapWith(Number) })
      .from(timeEntries)
      .innerJoin(projects, eq(projects.id, timeEntries.projectId))
      .innerJoin(customers, eq(customers.id, projects.customerId))
      .innerJoin(employees, eq(employees.id, timeEntries.employeeId))
      .where(tw)
      .groupBy(sql`1, 2`);
    const day = sql`(${laborEntries.startedAt})::date`;
    const lw = and(eq(laborEntries.orgId, orgId), sql`${laborEntries.endedAt} is not null`, sql`${day} between ${from} and ${to}`);
    const lKey = by === "person" ? sql<string>`${employees.id}::text` : by === "month" || by === "week" ? bucket(by, day) : sql<string>`'shop-floor'`;
    const lLabel = by === "person" ? sql<string>`${employees.name}` : by === "month" || by === "week" ? lKey : sql<string>`'Shop floor (work orders)'`;
    const lq = db
      .select({ key: lKey, label: lLabel, value: sql<number>`coalesce(sum(${laborEntries.hours}), 0)`.mapWith(Number), count: sql<number>`count(*)`.mapWith(Number) })
      .from(laborEntries)
      .innerJoin(employees, eq(employees.id, laborEntries.employeeId))
      .where(lw)
      .groupBy(sql`1, 2`);
    const both = [...(await tq), ...(await lq)];
    rows = merge(both).filter((r) => r.value !== 0);
    queries = [shown(tq), shown(lq)];
    docs = both.reduce((n, r) => n + r.count, 0);
    how = `Hours logged on projects and clocked on work orders, dated ${range(from, to)}${by === "project" || by === "customer" ? "; work-order time shows as one row" : ""}. Running timers count once stopped.`;
    list = "/time";
    if (by === "project") hrefOf = (k) => (k === "shop-floor" ? "/shop-floor" : `/projects/${k}`);
    if (by === "customer") hrefOf = (k) => (k === "shop-floor" ? undefined : `/customers/${k}`);
  }

  const unit = measure === "hours" ? "h" : "$";
  let out: SummaryRow[];
  let other: Summary["other"] = null;
  if (isTime(by)) {
    const spans = from.slice(0, 4) !== to.slice(0, 4);
    out = buckets(by, from, to).map((k) => {
      const r = rows.find((x) => x.key === k);
      return { key: k, label: bucketLabel(by, k, spans), value: round2(r?.value ?? 0), count: r?.count ?? 0 };
    });
  } else {
    const named = rows
      .map((r) => ({ key: r.key ?? "none", label: r.label ?? (measure === "purchases" ? "Lines with no product" : "Lines with no product"), value: round2(r.value), count: r.count, href: r.key && hrefOf ? hrefOf(r.key) : undefined }))
      .filter((r) => r.value !== 0)
      .sort((a, b) => b.value - a.value);
    out = named.slice(0, TOP);
    const rest = named.slice(TOP);
    if (rest.length) other = { names: rest.length, value: round2(rest.reduce((n, r) => n + r.value, 0)), count: rest.reduce((n, r) => n + r.count, 0) };
  }
  // Added up before rounding, so the total is the books' figure to the cent.
  const total = round2(rows.reduce((n, r) => n + r.value, 0));
  return {
    spec,
    title: specTitle(spec, asOf),
    from,
    to,
    unit,
    rows: out,
    other,
    total,
    count: docs,
    how,
    sql: queries.join("\n\n"),
    list,
    href: specHref(spec),
  };
}

const range = (from: string, to: string) => {
  const f = (s: string) => new Date(`${s}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return `${f(from)} to ${f(to)}`;
};

/** As a list export: what a saved view of a summary shows on Today and sends by email. */
export async function summaryExport(db: DbOrTx, orgId: string, spec: SummarySpec): Promise<Export & { summary: Summary }> {
  const s = await summarize(db, orgId, spec);
  const col = `${MEASURE_WORDS[spec.measure]}${s.unit === "h" ? " (h)" : ""}`;
  const name = BY_WORDS[spec.by];
  const rows: (string | number | null)[][] = s.rows.map((r) => [r.label, r.value]);
  if (s.other) rows.push([`Everything else (${s.other.names})`, s.other.value]);
  return { filename: `${spec.measure}-by-${spec.by}`, columns: [name[0].toUpperCase() + name.slice(1), col], rows, summary: s };
}
