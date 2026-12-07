import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { balanceSheet, profitAndLoss } from "@/modules/books/service";
import { apAging, arAging } from "@/modules/shipping/service";
import { customerMargins, customerMarginsShipped, jobMargins, onTimeDelivery } from "@/modules/reports/service";
import { orderMargins } from "@/modules/reports/margin";
import { orgModes } from "@/modules/platform/service";
import { keepsStock } from "@/lib/modes";
import { listProjects } from "@/modules/projects/service";
import { retailSummary } from "@/modules/retail/service";
import { inventoryLedgerValue } from "@/modules/inventory/service";
import { cashFlow, closeChecklist, salesTaxReport, vendor1099Report } from "@/modules/books/extras";
import { Card, PageHeader, Tabs, Stat } from "@/components/ui/page";
import { fmtDate, fmtMoney, fmtQty, today } from "@/lib/money";
import { BOOKS_TABS } from "../tabs";

export const metadata = { title: "Reports" };

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const t = today();
  const from = sp.from ?? `${t.slice(0, 4)}-01-01`;
  const to = sp.to ?? t;
  const year = Number(to.slice(0, 4));
  const modes = await orgModes(db, ctx.orgId);
  const stocked = keepsStock(modes);
  const [byInvoice, projectRows, counter, byOrder] = await Promise.all([
    stocked && !modes.make ? customerMarginsShipped(db, ctx.orgId, from, to) : Promise.resolve([]),
    modes.serve ? listProjects(db, ctx.orgId) : Promise.resolve([]),
    modes.retail ? retailSummary(db, ctx.orgId, 30, t) : Promise.resolve(null),
    modes.make || modes.stock || modes.sellOnline ? orderMargins(db, ctx.orgId, from, to, 40) : Promise.resolve([]),
  ]);
  const unbilledWork = projectRows.filter((r) => r.p.billing === "tm" && !["complete", "cancelled"].includes(r.p.status)).reduce((n, r) => n + r.s.unbilled, 0);
  // For a service firm, a customer is worth what their projects earned against what they cost.
  const byProjectCustomer = [...new Map(projectRows.map((r) => [r.p.customerId, r.customerName])).entries()]
    .map(([customerId, customer]) => {
      const mine = projectRows.filter((r) => r.p.customerId === customerId);
      const earned = mine.reduce((n, r) => n + r.s.earned, 0);
      const cost = mine.reduce((n, r) => n + r.s.cost, 0);
      return { customerId, customer, projects: mine.length, earned, cost, margin: earned - cost, marginPct: earned > 0 ? ((earned - cost) / earned) * 100 : null };
    })
    .filter((c) => c.earned > 0 || c.cost > 0)
    .sort((a, b) => b.earned - a.earned);
  const [pnl, bs, ar, ap, jobs, custs, otd, inv, cf, tax, v1099, close] = await Promise.all([
    profitAndLoss(db, ctx.orgId, from, to),
    balanceSheet(db, ctx.orgId, to),
    arAging(db, ctx.orgId, to),
    apAging(db, ctx.orgId, to),
    jobMargins(db, ctx.orgId, 30),
    customerMargins(db, ctx.orgId),
    onTimeDelivery(db, ctx.orgId, 90),
    inventoryLedgerValue(db, ctx.orgId),
    cashFlow(db, ctx.orgId, from, to),
    salesTaxReport(db, ctx.orgId, from, to),
    vendor1099Report(db, ctx.orgId, year),
    closeChecklist(db, ctx.orgId, to),
  ]);
  const Row = ({ r }: { r: { id: string; code: string; name: string; balance: number } }) => (
    <tr>
      <td>
        <Link href={`/books/${r.id}`} className="text-brand hover:underline">
          {r.code} {r.name}
        </Link>
      </td>
      <td className="num">{fmtMoney(r.balance)}</td>
    </tr>
  );
  return (
    <>
      <PageHeader title="Reports" />
      <Tabs tabs={BOOKS_TABS} current="/books/reports" />
      <form className="mb-4 flex items-center gap-2 text-sm">
        <span className="text-ink-3">Period</span>
        <input type="date" name="from" defaultValue={from} className="rounded border border-line bg-white px-2 py-1" />
        <span className="text-ink-3">to</span>
        <input type="date" name="to" defaultValue={to} className="rounded border border-line bg-white px-2 py-1" />
        <button className="rounded border border-line bg-white px-3 py-1">Run</button>
        <a href={`/api/export?kind=journal&from=${from}&to=${to}`} className="ml-auto text-brand hover:underline">
          Export journal (CSV)
        </a>
      </form>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Net income" value={fmtMoney(pnl.netIncome)} tone={pnl.netIncome >= 0 ? "good" : "bad"} hint={`${fmtDate(from)} – ${fmtDate(to)}`} />
        <Stat label="Cash" value={fmtMoney(bs.assets.filter((a) => a.subtype === "cash").reduce((s, a) => s + a.balance, 0))} hint={`as of ${fmtDate(to)}`} />
        {stocked ? (
          <Stat label={modes.make ? "Inventory + WIP" : "Inventory"} value={fmtMoney(inv + bs.assets.filter((a) => a.subtype === "wip").reduce((s, a) => s + a.balance, 0))} hint={modes.make ? undefined : "at average cost"} />
        ) : (
          <Stat label="Receivables" value={fmtMoney(ar.buckets.total)} hint="invoiced and not yet paid" />
        )}
        {modes.serve && !stocked ? (
          <Stat label="Unbilled work" value={fmtMoney(unbilledWork)} hint="logged, not yet invoiced or in the books" />
        ) : counter && !modes.make ? (
          <Stat label="Counter margin, 30 d" value={counter.marginPct === null ? "—" : `${counter.marginPct.toFixed(0)}%`} hint={`${fmtMoney(counter.revenue)} sold`} />
        ) : (
          <Stat label="On-time delivery, 90 d" value={otd.pct === null ? "—" : `${otd.pct.toFixed(0)}%`} hint={`${otd.onTime}/${otd.total} shipments`} />
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={`Profit and loss · ${fmtDate(from)} – ${fmtDate(to)}`} padded={false}>
          <table className="data">
            <tbody>
              <tr>
                <th colSpan={2}>Revenue</th>
              </tr>
              {pnl.revenue.filter((r) => r.balance).map((r) => (
                <Row key={r.id} r={r} />
              ))}
              <tr>
                <td className="font-medium">Total revenue</td>
                <td className="num font-medium">{fmtMoney(pnl.totalRevenue)}</td>
              </tr>
              <tr>
                <th colSpan={2}>Expenses</th>
              </tr>
              {pnl.expenses.filter((r) => r.balance).map((r) => (
                <Row key={r.id} r={r} />
              ))}
              <tr>
                <td className="font-medium">Total expenses</td>
                <td className="num font-medium">{fmtMoney(pnl.totalExpense)}</td>
              </tr>
              <tr>
                <td className="font-semibold">Net income</td>
                <td className={`num font-semibold ${pnl.netIncome < 0 ? "text-bad" : ""}`}>{fmtMoney(pnl.netIncome)}</td>
              </tr>
            </tbody>
          </table>
        </Card>
        <Card title={`Balance sheet · as of ${fmtDate(to)}`} padded={false}>
          <table className="data">
            <tbody>
              <tr>
                <th colSpan={2}>Assets</th>
              </tr>
              {bs.assets.filter((r) => r.balance).map((r) => (
                <Row key={r.id} r={r} />
              ))}
              <tr>
                <td className="font-medium">Total assets</td>
                <td className="num font-medium">{fmtMoney(bs.totalAssets)}</td>
              </tr>
              <tr>
                <th colSpan={2}>Liabilities</th>
              </tr>
              {bs.liabilities.filter((r) => r.balance).map((r) => (
                <Row key={r.id} r={r} />
              ))}
              <tr>
                <td className="font-medium">Total liabilities</td>
                <td className="num font-medium">{fmtMoney(bs.totalLiabilities)}</td>
              </tr>
              <tr>
                <th colSpan={2}>Equity</th>
              </tr>
              {bs.equity.filter((r) => r.balance).map((r) => (
                <Row key={r.id} r={r} />
              ))}
              <tr>
                <td>Current earnings</td>
                <td className="num">{fmtMoney(bs.currentEarnings)}</td>
              </tr>
              <tr>
                <td className="font-medium">Total equity</td>
                <td className="num font-medium">{fmtMoney(bs.totalEquity)}</td>
              </tr>
              <tr>
                <td className="font-semibold">Liabilities + equity</td>
                <td className={`num font-semibold ${Math.abs(bs.totalLiabilities + bs.totalEquity - bs.totalAssets) < 0.005 ? "text-good" : "text-bad"}`}>{fmtMoney(bs.totalLiabilities + bs.totalEquity)}</td>
              </tr>
            </tbody>
          </table>
        </Card>
        <Card title="Receivables aging" padded={false}>
          <table className="data">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Due</th>
                <th className="num">Open</th>
              </tr>
            </thead>
            <tbody>
              {ar.rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/invoices/${r.id}`} className="text-brand hover:underline">
                      {r.number}
                    </Link>
                  </td>
                  <td>{r.customerName}</td>
                  <td className={r.dueDate < t ? "text-bad" : ""}>{fmtDate(r.dueDate)}</td>
                  <td className="num">{fmtMoney(r.open)}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={3} className="text-right text-xs text-ink-3">
                  current {fmtMoney(ar.buckets.current)} · 1–30 {fmtMoney(ar.buckets.d1_30)} · 31–60 {fmtMoney(ar.buckets.d31_60)} · 61–90 {fmtMoney(ar.buckets.d61_90)} · 90+ {fmtMoney(ar.buckets.over90)}
                </td>
                <td className="num font-semibold">{fmtMoney(ar.buckets.total)}</td>
              </tr>
            </tbody>
          </table>
        </Card>
        <Card title="Payables aging" padded={false}>
          <table className="data">
            <thead>
              <tr>
                <th>Bill</th>
                <th>Vendor</th>
                <th>Due</th>
                <th className="num">Open</th>
              </tr>
            </thead>
            <tbody>
              {ap.rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/bills/${r.id}`} className="text-brand hover:underline">
                      {r.number}
                    </Link>
                  </td>
                  <td>{r.vendorName}</td>
                  <td className={r.dueDate < t ? "text-bad" : ""}>{fmtDate(r.dueDate)}</td>
                  <td className="num">{fmtMoney(r.open)}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={3} className="text-right text-xs text-ink-3">
                  current {fmtMoney(ap.buckets.current)} · 1–30 {fmtMoney(ap.buckets.d1_30)} · 31–60 {fmtMoney(ap.buckets.d31_60)} · 61–90 {fmtMoney(ap.buckets.d61_90)} · 90+ {fmtMoney(ap.buckets.over90)}
                </td>
                <td className="num font-semibold">{fmtMoney(ap.buckets.total)}</td>
              </tr>
            </tbody>
          </table>
        </Card>
        {byOrder.length ? (
          <Card title={`Margin by order, ${fmtDate(from)} to ${fmtDate(to)}`} padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Date</th>
                  <th className="num">Price</th>
                  <th className="num">Estimated</th>
                  <th className="num">Actual</th>
                  <th className="num">Margin</th>
                </tr>
              </thead>
              <tbody>
                {byOrder.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/orders/${r.id}`} className="text-brand hover:underline">
                        {r.number}
                      </Link>
                    </td>
                    <td>{r.customerName}</td>
                    <td>{fmtDate(r.orderDate)}</td>
                    <td className="num">{fmtMoney(r.price)}</td>
                    <td className="num">{fmtMoney(r.estimate)}</td>
                    <td className="num">{r.actual === null ? <span className="text-ink-3">—</span> : fmtMoney(r.actual)}</td>
                    <td className={`num ${r.marginPct !== null && r.marginPct < 0 ? "text-bad" : ""}`}>
                      {fmtMoney(r.margin)} {r.marginPct === null ? "" : `(${r.marginPct.toFixed(0)}%)`}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3} className="text-right font-medium">
                    {byOrder.length} orders
                  </td>
                  <td className="num font-medium">{fmtMoney(byOrder.reduce((n, r) => n + r.price, 0))}</td>
                  <td className="num font-medium">{fmtMoney(byOrder.reduce((n, r) => n + r.estimate, 0))}</td>
                  <td className="num font-medium">{fmtMoney(byOrder.reduce((n, r) => n + (r.actual ?? r.estimate), 0))}</td>
                  <td className="num font-medium">
                    {fmtMoney(byOrder.reduce((n, r) => n + r.margin, 0))} ({((byOrder.reduce((n, r) => n + r.margin, 0) / Math.max(1, byOrder.reduce((n, r) => n + r.price, 0))) * 100).toFixed(0)}%)
                  </td>
                </tr>
              </tfoot>
            </table>
            <p className="px-4 py-2 text-xs text-ink-3">Shipped, invoiced and closed orders by order date. Estimated is the quote&apos;s cost build-up or the standard cost; actual is what the work orders cost or the average cost at shipping. Open the order for the line-by-line and the reason.</p>
          </Card>
        ) : null}
        {modes.make ? (
          <>
          <Card title="Job margins (last 30 completed)" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>WO</th>
                  <th>Customer</th>
                  <th className="num">Qty</th>
                  <th className="num">Revenue</th>
                  <th className="num">Cost</th>
                  <th className="num">Margin</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.woId}>
                    <td>
                      <Link href={`/work-orders/${j.woId}`} className="text-brand hover:underline">
                        {j.woNumber}
                      </Link>{" "}
                      <span className="text-ink-3">{j.sku}</span>
                    </td>
                    <td>{j.customerName ?? <span className="text-ink-3">stock</span>}</td>
                    <td className="num">{fmtQty(j.qtyComplete)}</td>
                    <td className="num">{j.revenue === null ? "—" : fmtMoney(j.revenue)}</td>
                    <td className="num">{fmtMoney(j.cost)}</td>
                    <td className={`num ${j.margin !== null && j.margin < 0 ? "text-bad" : ""}`}>{j.margin === null ? "—" : `${fmtMoney(j.margin)} (${j.marginPct?.toFixed(0)}%)`}</td>
                  </tr>
                ))}
                {!jobs.length ? (
                  <tr>
                    <td colSpan={6} className="text-ink-3">
                      Complete a work order to see margin.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Card>
          <Card title="Margin by customer" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th className="num">Jobs</th>
                  <th className="num">Revenue</th>
                  <th className="num">Cost</th>
                  <th className="num">Margin</th>
                </tr>
              </thead>
              <tbody>
                {custs.map((c) => (
                  <tr key={c.customer}>
                    <td>{c.customer}</td>
                    <td className="num">{c.jobs}</td>
                    <td className="num">{fmtMoney(c.revenue)}</td>
                    <td className="num">{fmtMoney(c.cost)}</td>
                    <td className={`num ${c.margin < 0 ? "text-bad" : ""}`}>
                      {fmtMoney(c.margin)} ({c.marginPct.toFixed(0)}%)
                    </td>
                  </tr>
                ))}
                {!custs.length ? (
                  <tr>
                    <td colSpan={5} className="text-ink-3">
                      No completed customer jobs yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Card>
          </>
        ) : null}
        {modes.serve ? (
          <Card title="Margin by project" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Customer</th>
                  <th className="num">Hours</th>
                  <th className="num">Earned</th>
                  <th className="num">Cost</th>
                  <th className="num">Margin</th>
                </tr>
              </thead>
              <tbody>
                {projectRows
                  .filter((r) => r.s.cost > 0 || r.s.earned > 0)
                  .slice(0, 30)
                  .map(({ p, customerName, s: ps }) => (
                    <tr key={p.id}>
                      <td>
                        <Link href={`/projects/${p.id}`} className="text-brand hover:underline">
                          {p.number}
                        </Link>{" "}
                        <span className="text-ink-3">{p.name}</span>
                      </td>
                      <td>{customerName}</td>
                      <td className="num">{fmtQty(ps.hours)}</td>
                      <td className="num">{fmtMoney(ps.earned)}</td>
                      <td className="num">{fmtMoney(ps.cost)}</td>
                      <td className={`num ${ps.margin < 0 ? "text-bad" : ""}`}>
                        {fmtMoney(ps.margin)}
                        {ps.marginPct !== null ? ` (${ps.marginPct.toFixed(0)}%)` : ""}
                      </td>
                    </tr>
                  ))}
                {!projectRows.length ? (
                  <tr>
                    <td colSpan={6} className="text-ink-3">
                      No projects yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            <p className="px-3 py-2 text-xs text-ink-3">Earned is billed plus unbilled on time and materials; on an open fixed-price job, the share of the price the hours worked represent.</p>
          </Card>
        ) : null}
        {counter ? (
          <Card title="Counter sales by item, last 30 days" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Sold</th>
                  <th className="num">Sales</th>
                  <th className="num">Stock used</th>
                  <th className="num">Margin</th>
                </tr>
              </thead>
              <tbody>
                {counter.top.map((r) => (
                  <tr key={r.itemId ?? r.description}>
                    <td>{r.itemId ? <Link href={`/items/${r.itemId}`} className="text-brand hover:underline">{r.description}</Link> : r.description}</td>
                    <td className="num">{fmtQty(r.qty)}</td>
                    <td className="num">{fmtMoney(r.amount)}</td>
                    <td className="num">{fmtMoney(r.cost)}</td>
                    <td className="num">{r.amount > 0 ? `${fmtMoney(r.amount - r.cost)} (${(((r.amount - r.cost) / r.amount) * 100).toFixed(0)}%)` : "—"}</td>
                  </tr>
                ))}
                {!counter.top.length ? (
                  <tr>
                    <td colSpan={5} className="text-ink-3">
                      No days entered yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Card>
        ) : null}
        {modes.serve ? (
          <Card title="Margin by customer, all projects" padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th className="num">Projects</th>
                  <th className="num">Earned</th>
                  <th className="num">Cost</th>
                  <th className="num">Margin</th>
                </tr>
              </thead>
              <tbody>
                {byProjectCustomer.map((c) => (
                  <tr key={c.customerId}>
                    <td>
                      <Link href={`/customers/${c.customerId}`} className="text-brand hover:underline">
                        {c.customer}
                      </Link>
                    </td>
                    <td className="num">{c.projects}</td>
                    <td className="num">{fmtMoney(c.earned)}</td>
                    <td className="num">{fmtMoney(c.cost)}</td>
                    <td className={`num ${c.margin < 0 ? "text-bad" : ""}`}>
                      {fmtMoney(c.margin)}
                      {c.marginPct !== null ? ` (${c.marginPct.toFixed(0)}%)` : ""}
                    </td>
                  </tr>
                ))}
                {!byProjectCustomer.length ? (
                  <tr>
                    <td colSpan={5} className="text-ink-3">
                      No project work yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Card>
        ) : null}
        {!stocked || modes.make ? null : (
          <Card title={`Margin by customer${modes.serve ? " on goods" : ""} · ${fmtDate(from)} – ${fmtDate(to)}`} padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th className="num">Invoices</th>
                  <th className="num">Invoiced</th>
                  <th className="num">Cost</th>
                  <th className="num">Margin</th>
                </tr>
              </thead>
              <tbody>
                {byInvoice.slice(0, 40).map((c) => (
                  <tr key={c.customerId}>
                    <td>
                      <Link href={`/customers/${c.customerId}`} className="text-brand hover:underline">
                        {c.customer}
                      </Link>
                    </td>
                    <td className="num">{c.invoices}</td>
                    <td className="num">{fmtMoney(c.revenue)}</td>
                    <td className="num">{fmtMoney(c.cost)}</td>
                    <td className={`num ${c.margin < 0 ? "text-bad" : ""}`}>
                      {fmtMoney(c.margin)}
                      {c.marginPct !== null ? ` (${c.marginPct.toFixed(0)}%)` : ""}
                    </td>
                  </tr>
                ))}
                {!byInvoice.length ? (
                  <tr>
                    <td colSpan={5} className="text-ink-3">
                      Nothing invoiced in the period.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            <p className="px-3 py-2 text-xs text-ink-3">Invoiced for shipments in the period, against what those goods cost at average cost.{counter ? " Counter sales are in the table by item." : ""}</p>
          </Card>
        )}
        <Card title={`Cash flow · ${fmtDate(from)} – ${fmtDate(to)}`} padded={false}>
          <table className="data">
            <tbody>
              <tr>
                <td>Net income</td>
                <td className="num">{fmtMoney(cf.netIncome)}</td>
              </tr>
              <tr>
                <td className="pl-6 text-ink-2">Change in receivables</td>
                <td className="num">{fmtMoney(-cf.arChange)}</td>
              </tr>
              <tr>
                <td className="pl-6 text-ink-2">Change in inventory and WIP</td>
                <td className="num">{fmtMoney(-cf.inventoryChange)}</td>
              </tr>
              <tr>
                <td className="pl-6 text-ink-2">Change in payables and accruals</td>
                <td className="num">{fmtMoney(cf.apChange)}</td>
              </tr>
              <tr className="font-medium">
                <td>Cash from operations</td>
                <td className="num">{fmtMoney(cf.operating)}</td>
              </tr>
              <tr>
                <td>Cash from investing (fixed assets)</td>
                <td className="num">{fmtMoney(cf.investing)}</td>
              </tr>
              <tr>
                <td>Cash from financing (owner)</td>
                <td className="num">{fmtMoney(cf.financing)}</td>
              </tr>
              <tr className="font-semibold">
                <td>Change in cash</td>
                <td className="num">{fmtMoney(cf.cashChange)}</td>
              </tr>
              {Math.abs(cf.unexplained) > 0.005 ? (
                <tr>
                  <td className="text-xs text-ink-3">Not explained by the lines above (other balance-sheet accounts)</td>
                  <td className="num text-xs text-ink-3">{fmtMoney(cf.unexplained)}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
        <Card title="Close checklist" padded={false}>
          <table className="data">
            <tbody>
              <tr>
                <td>Bank lines not reconciled</td>
                <td className={`num ${close.bankUnreconciled ? "text-warn" : "text-good"}`}>{close.bankUnreconciled}</td>
              </tr>
              <tr>
                <td>Receipts not yet billed by the vendor</td>
                <td className={`num ${close.receivedNotBilled.count ? "text-warn" : "text-good"}`}>
                  {close.receivedNotBilled.count} · {fmtMoney(close.receivedNotBilled.amount)}
                </td>
              </tr>
              <tr>
                <td>Overdue receivables</td>
                <td className={`num ${close.overdueAr.count ? "text-warn" : "text-good"}`}>
                  {close.overdueAr.count} · {fmtMoney(close.overdueAr.amount)}
                </td>
              </tr>
              <tr>
                <td>Overdue payables</td>
                <td className={`num ${close.overdueAp.count ? "text-warn" : "text-good"}`}>
                  {close.overdueAp.count} · {fmtMoney(close.overdueAp.amount)}
                </td>
              </tr>
              {modes.make ? (
                <tr>
                  <td>Work orders open in WIP</td>
                  <td className="num">
                    {close.openWip.count} · {fmtMoney(close.openWip.amount)}
                  </td>
                </tr>
              ) : null}
              {modes.serve ? (
                <tr>
                  <td>Time and expenses not yet invoiced</td>
                  <td className={`num ${unbilledWork ? "text-warn" : "text-good"}`}>{fmtMoney(unbilledWork)}</td>
                </tr>
              ) : null}
              <tr>
                <td>Recurring entries due</td>
                <td className={`num ${close.templatesDue ? "text-warn" : "text-good"}`}>{close.templatesDue}</td>
              </tr>
            </tbody>
          </table>
        </Card>
        <Card title={`Sales tax · ${fmtDate(from)} – ${fmtDate(to)}`} padded={false}>
          <table className="data">
            <thead>
              <tr>
                <th>Month</th>
                <th className="num">Taxable sales</th>
                <th className="num">Exempt sales</th>
                <th className="num">Tax collected</th>
              </tr>
            </thead>
            <tbody>
              {tax.map((r) => (
                <tr key={r.month}>
                  <td>{r.month}</td>
                  <td className="num">{fmtMoney(r.taxable)}</td>
                  <td className="num">{fmtMoney(r.exempt)}</td>
                  <td className="num">{fmtMoney(r.tax)}</td>
                </tr>
              ))}
              {!tax.length ? (
                <tr>
                  <td colSpan={4} className="text-ink-3">
                    No taxable sales in the period.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
        <Card title={`1099 vendors · ${year}`} padded={false}>
          <table className="data">
            <thead>
              <tr>
                <th>Vendor</th>
                <th>Tax ID</th>
                <th className="num">Paid</th>
                <th>Reportable</th>
              </tr>
            </thead>
            <tbody>
              {v1099.map((r) => (
                <tr key={r.vendorId}>
                  <td>
                    <Link href={`/vendors/${r.vendorId}`} className="text-brand hover:underline">
                      {r.name}
                    </Link>
                  </td>
                  <td className="text-ink-3">{r.taxId ?? "missing"}</td>
                  <td className="num">{fmtMoney(r.paid)}</td>
                  <td>{r.reportable ? "Yes (≥ $600)" : "No"}</td>
                </tr>
              ))}
              {!v1099.length ? (
                <tr>
                  <td colSpan={4} className="text-ink-3">
                    No payments to 1099 vendors this year. Mark vendors as 1099 on their page.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
