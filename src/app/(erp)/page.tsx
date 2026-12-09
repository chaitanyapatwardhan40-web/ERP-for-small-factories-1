import Link from "@/components/ui/link";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { todaySummary } from "@/modules/reports/service";
import { latePoLines } from "@/modules/purchasing/service";
import { and, asc, eq, gte, lte, ne, sql } from "drizzle-orm";
import { activities, assets, invoices, maintenanceTasks, orgs, quotes } from "@/lib/db/schema";
import { businessTypeOf, modesOf } from "@/lib/modes";
import { backorders } from "@/modules/sales/backorders";
import { guideFor } from "@/content/business";
import { pathFor } from "@/content/walkthrough";
import { listProjects, runningTimers, timesheet } from "@/modules/projects/service";
import { retailSummary } from "@/modules/retail/service";
import { completeActivityAction } from "@/modules/parties/actions";
import { ordersFromOutside, SOURCE_WORDS } from "@/modules/webshop/service";
import { dismissSetupAction } from "@/modules/platform/actions";
import { setupChecklist } from "@/modules/platform/setup";
import { trends } from "@/modules/reports/trends";
import { pinnedViews, renderView, viewHref } from "@/modules/views/service";
import { TrendsCard } from "@/components/trends";
import { FlagsCard } from "@/components/flags-card";
import { SummaryChart } from "@/components/charts/summary-chart";
import { figure } from "@/lib/figures";
import { flagsFor } from "@/modules/flags/service";
import { Card, PageHeader, Stat, StatusBadge, EmptyState } from "@/components/ui/page";
import { addDays, fmtDate, fmtDateTime, fmtMoney, fmtQty } from "@/lib/money";

export const metadata = { title: "Today" };

const MONEY_COL = /value|total|subtotal|open|paid|amount|freight|tax|material|labour|outside|overhead|credit limit|cost|price/i;
const cell = (c: string | number | null | undefined, col: string) => (typeof c === "number" ? (MONEY_COL.test(col) ? fmtMoney(c) : fmtQty(c)) : (c ?? ""));
/** Up to six columns of a pinned view: the first few and the money ones, so the total is always in sight. */
const pick = (columns: string[]) => {
  const money = columns.map((c, i) => (MONEY_COL.test(c) ? i : -1)).filter((i) => i >= 0);
  const keep = new Set<number>(money.slice(-2));
  for (let i = 0; i < columns.length && keep.size < 6; i++) keep.add(i);
  return [...keep].sort((a, b) => a - b);
};

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ practice?: string }> }) {
  const { practice } = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const s = await todaySummary(db, ctx.orgId);
  const [orgRow] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
  const practiceOf = orgRow?.settings.practiceOf;
  const setup = orgRow?.settings.demoBuiltOn || practiceOf ? null : await setupChecklist(db, ctx.orgId);
  const showSetup = !!setup && !setup.complete && !setup.dismissed;
  const modes = modesOf(orgRow?.settings);
  // Sales orders are the business for a maker or a trader; for a shop with a till they are a sideline (catering, accounts).
  const goods = modes.make || modes.sellOnline || (modes.stock && !modes.retail);
  const trader = goods && !modes.make;
  const guide = guideFor(pathFor(businessTypeOf(orgRow?.settings)).type);
  const sample = !!orgRow?.settings.demoBuiltOn;
  const weekFrom = addDays(s.date, -((new Date(`${s.date}T12:00:00Z`).getUTCDay() + 6) % 7));
  const [projectRows, timers, weekTime, retail] = await Promise.all([
    modes.serve ? listProjects(db, ctx.orgId, { status: "open" }) : Promise.resolve([]),
    modes.serve ? runningTimers(db, ctx.orgId) : Promise.resolve([]),
    modes.serve ? timesheet(db, ctx.orgId, { from: weekFrom, to: addDays(weekFrom, 6) }) : Promise.resolve([]),
    modes.retail ? retailSummary(db, ctx.orgId, 7, s.date) : Promise.resolve(null),
  ]);
  const unbilledTotal = projectRows.reduce((n, r) => n + (r.p.billing === "tm" ? r.s.unbilled : 0), 0);
  const hoursWeek = weekTime.reduce((n, r) => n + Number(r.t.hours), 0);
  const overBudget = projectRows.filter((r) => (r.s.budgetUsedPct ?? 0) > 100 || (r.s.hoursUsedPct ?? 0) > 100);
  const anyDemand = s.shortages.slice(0, 8).some((r) => r.demand > 0);
  const retailMax = Math.max(1, ...(retail?.byDay.map((d) => d.revenue) ?? [1]));
  const [short, tasksDue, quotesOut, billed] = await Promise.all([
    trader ? backorders(db, ctx.orgId, s.date) : Promise.resolve({ lines: [], items: [] }),
    db
      .select({ t: maintenanceTasks, asset: assets.name })
      .from(maintenanceTasks)
      .innerJoin(assets, eq(assets.id, maintenanceTasks.assetId))
      .where(and(eq(maintenanceTasks.orgId, ctx.orgId), lte(maintenanceTasks.nextDueAt, addDays(s.date, 3))))
      .orderBy(asc(maintenanceTasks.nextDueAt))
      .limit(6),
    modes.serve
      ? db
          .select({ n: sql<number>`count(*)`.mapWith(Number), total: sql<number>`coalesce(sum(${quotes.subtotal}), 0)`.mapWith(Number) })
          .from(quotes)
          .where(and(eq(quotes.orgId, ctx.orgId), eq(quotes.status, "sent")))
      : Promise.resolve([]),
    modes.serve
      ? db
          .select({ total: sql<number>`coalesce(sum(${invoices.subtotal}), 0)`.mapWith(Number) })
          .from(invoices)
          .where(and(eq(invoices.orgId, ctx.orgId), ne(invoices.status, "void"), gte(invoices.issueDate, addDays(s.date, -30))))
      : Promise.resolve([]),
  ]);
  const [trendRows, pins, flags] = await Promise.all([trends(db, ctx.orgId, modes, s.date), pinnedViews(db, ctx.orgId), flagsFor(db, ctx.orgId, { asOf: s.date })]);
  const pinned = (await Promise.all(pins.map(async (v) => ({ v, r: await renderView(db, ctx.orgId, v, 8) })))).filter((x) => x.r);
  const outside = await ordersFromOutside(db, ctx.orgId);
  const [latePos, followUps] = await Promise.all([
    latePoLines(db, ctx.orgId, s.date),
    db
      .select({
        a: activities,
        party: sql<string>`coalesce((select name from customers c where c.id = ${activities.partyId}), (select name from vendors v where v.id = ${activities.partyId}), (select company from leads l where l.id = ${activities.partyId}))`,
      })
      .from(activities)
      .where(and(eq(activities.orgId, ctx.orgId), eq(activities.done, false), lte(activities.dueAt, new Date(`${addDays(s.date, 1)}T00:00:00`))))
      .orderBy(asc(activities.dueAt))
      .limit(15),
  ]);
  return (
    <>
      <PageHeader
        title="Today"
        description={`${ctx.session.org!.name} · ${fmtDate(s.date)}`}
        actions={
          sample ? null : (
            <Link href="/walkthrough" className="text-sm text-brand hover:underline">
              New here? Follow the walkthrough for your kind of business →
            </Link>
          )
        }
      />
      {practice === "new" ? <div className="no-print mb-4 rounded border border-good/30 bg-good-soft px-3 py-2 text-sm text-good">This is your practice workspace: a copy of your company, made just now. Try anything here; reset it from Settings when you want a fresh copy.</div> : null}
      {practice === "reset" ? <div className="no-print mb-4 rounded border border-good/30 bg-good-soft px-3 py-2 text-sm text-good">The practice workspace is a fresh copy of your company again.</div> : null}
      {showSetup && setup ? (
        <div className="no-print mb-4 rounded border border-brand/30 bg-white p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <span className="font-medium">Set up in an hour</span>
              <span className="ml-2 text-sm text-ink-3">
                {setup.done} of {setup.total} done
              </span>
            </div>
            {ctx.role === "owner" ? (
              <form action={dismissSetupAction}>
                <button type="submit" className="text-xs text-ink-3 hover:text-ink">
                  Hide this
                </button>
              </form>
            ) : null}
          </div>
          <ol className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {setup.items.map((i) => (
              <li key={i.key} className="flex items-start gap-2">
                <span className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] ${i.done ? "border-good bg-good text-white" : "border-line text-transparent"}`}>✓</span>
                {i.done ? (
                  <span className="text-ink-3 line-through">{i.label}</span>
                ) : (
                  <span>
                    <Link href={i.href} className="text-brand hover:underline">
                      {i.label}
                    </Link>
                    {i.hint ? <span className="block text-xs text-ink-3">{i.hint}</span> : null}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {sample ? (
        <div className="no-print mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded border border-line bg-white px-3 py-2 text-sm">
          <span className="text-ink-2">
            <span className="font-medium text-ink">{ctx.session.org!.name}</span> is a sample company: {guide.sample.kind}. Change anything; it resets.
          </span>
          <Link href="/walkthrough" className="text-brand hover:underline">
            Walk through it →
          </Link>
          <Link href={`/for/${guide.slug}`} className="text-brand hover:underline">
            How this kind of business uses Kitwise
          </Link>
          <Link href="/for" className="text-ink-2 hover:text-ink">
            Other sample businesses
          </Link>
        </div>
      ) : null}
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        {modes.retail && retail ? (
          <>
            <Stat label={retail.last ? `Sales, ${fmtDate(retail.last.saleDate)}` : "Last day's sales"} value={retail.last ? fmtMoney(retail.last.subtotal) : "—"} hint={retail.last ? "last day entered" : "enter a day to start"} />
            <Stat label="Sales, last 7 days" value={fmtMoney(retail.revenue)} hint={`${fmtMoney(retail.avgPerDay)} a day`} />
            <Stat label="Gross margin, 7 days" value={retail.marginPct === null ? "—" : `${retail.marginPct.toFixed(0)}%`} hint={`${fmtMoney(retail.cogs)} of stock used`} tone={retail.marginPct !== null && retail.marginPct < 55 ? "warn" : undefined} />
          </>
        ) : null}
        {modes.serve ? (
          <>
            <Stat label="Open projects" value={projectRows.length} hint={overBudget.length ? `${overBudget.length} over budget` : "all inside budget"} tone={overBudget.length ? "warn" : undefined} />
            <Stat label="Unbilled" value={fmtMoney(unbilledTotal)} hint="time and expenses ready to invoice" tone={unbilledTotal > 0 ? "warn" : undefined} />
            <Stat label="Hours this week" value={fmtQty(hoursWeek)} hint={timers.length ? `${timers.length} timer${timers.length > 1 ? "s" : ""} running` : "no timers running"} />
            <Stat label="Invoiced, 30 days" value={fmtMoney(billed[0]?.total ?? 0)} hint={quotesOut[0]?.n ? `${quotesOut[0].n} quote${quotesOut[0].n === 1 ? "" : "s"} out, ${fmtMoney(quotesOut[0].total)}` : "no quotes waiting"} />
          </>
        ) : null}
        {goods ? (
          <>
            <Stat label="Late orders" value={s.late.length} tone={s.late.length ? "bad" : "good"} hint={trader && s.otd.pct !== null ? `${s.dueThisWeek.length} due this week · ${s.otd.pct.toFixed(0)}% on time, 30 days` : `${s.dueThisWeek.length} due this week`} />
            <Stat label="Open backlog" value={fmtMoney(s.backlog)} hint={`${s.openOrders.length} open orders`} />
            {trader ? <Stat label="On backorder" value={short.lines.length} tone={short.lines.length ? "warn" : "good"} hint={short.lines.length ? `${short.items.filter((i) => i.toBuy > 0).length} not on order yet` : "every confirmed line can ship"} /> : null}
            {trader ? null : <Stat label="On-time delivery" value={s.otd.pct === null ? "—" : `${s.otd.pct.toFixed(0)}%`} hint={`${s.otd.onTime}/${s.otd.total} shipments, 30 days`} tone={s.otd.pct !== null && s.otd.pct < 90 ? "warn" : undefined} />}
          </>
        ) : null}
        {goods || modes.retail ? <Stat label={modes.make ? "Shortages" : "To buy"} value={s.shortages.length} tone={s.shortages.length ? "warn" : undefined} hint={modes.make ? "items to buy now" : "at or under the reorder point"} /> : null}
        <Stat label="Cash" value={fmtMoney(s.cash)} hint="per the ledger" />
        <Stat label="Receivables" value={fmtMoney(s.arOpen)} hint={s.arOverdue ? `${fmtMoney(s.arOverdue)} overdue` : "nothing overdue"} tone={s.arOverdue ? "warn" : undefined} />
        <Stat label="Payables" value={fmtMoney(s.apOpen)} hint={`${fmtMoney(s.apDueWeek)} due within 7 days`} />
        {goods || modes.retail ? <Stat label={modes.make ? "Inventory + WIP" : "Inventory"} value={fmtMoney(s.inventoryValue + s.wip)} hint={modes.make ? `${fmtMoney(s.wip)} in WIP` : "at average cost"} /> : null}
      </div>
      <FlagsCard flags={flags} canDismiss={can(ctx.role, "flags.dismiss")} />
      <div className="grid gap-4 lg:grid-cols-2">
        <TrendsCard trends={trendRows} />
        {pinned.map(({ v, r }) => (
          <Card
            key={v.id}
            title={
              <span>
                {v.name} <span className="font-normal text-ink-3">· {r!.summary ? figure(r!.summary.total, r!.summary.unit) : r!.count}</span>
              </span>
            }
            actions={
              <Link href={`${viewHref(v)}${viewHref(v).includes("?") ? "&" : "?"}view=${v.id}`} className="text-xs text-brand hover:underline">
                {r!.summary ? "Open" : "Open the list"}
              </Link>
            }
            padded={false}
          >
            {r!.summary ? (
              <div className="p-4">
                <SummaryChart summary={r!.summary} />
              </div>
            ) : r!.rows.length ? (
              <div className="overflow-x-auto">
                <table className="data">
                  <thead>
                    <tr>
                      {pick(r!.columns).map((j) => (
                        <th key={j} className={typeof r!.rows[0]?.[j] === "number" ? "num" : ""}>
                          {r!.columns[j]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {r!.rows.map((row, i) => (
                      <tr key={i}>
                        {pick(r!.columns).map((j) => (
                          <td key={j} className={typeof row[j] === "number" ? "num" : ""}>
                            {cell(row[j], r!.columns[j])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      {pick(r!.columns).map((j, k) => (
                        <td key={j} className={`font-medium ${k === 0 ? "" : "num"}`}>
                          {k === 0 ? `${r!.count} rows` : r!.totals[j] === null ? "" : cell(r!.totals[j], r!.columns[j])}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : (
              <div className="p-4">
                <EmptyState title="Nothing matches" hint="The view's filters match no rows right now." />
              </div>
            )}
          </Card>
        ))}
        {modes.retail && retail ? (
          <>
            <Card title="Sales this week" actions={<Link href="/sales/new" className="text-xs text-brand hover:underline">Enter a day</Link>}>
              {retail.byDay.length ? (
                <>
                  <div className="flex h-28 items-end gap-2">
                    {retail.byDay.map((d) => (
                      <div key={d.date} className="flex flex-1 flex-col items-center gap-1" title={`${fmtDate(d.date)} · ${fmtMoney(d.revenue)}`}>
                        <div className="w-full rounded-t bg-brand/75" style={{ height: `${Math.max(4, (d.revenue / retailMax) * 96)}px` }} />
                        <div className="text-[10px] text-ink-3">{new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })}</div>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-ink-3">
                    {fmtMoney(retail.revenue)} over {retail.daysWithSales} days · <Link href="/sales" className="text-brand hover:underline">all days</Link>
                  </p>
                </>
              ) : (
                <EmptyState title="No sales entered this week" hint="At close, enter how many of each item sold." />
              )}
            </Card>
            <Card title="Best sellers, 7 days" padded={false}>
              {retail.top.length ? (
                <table className="data">
                  <tbody>
                    {retail.top.slice(0, 6).map((t) => (
                      <tr key={t.itemId ?? t.description}>
                        <td>{t.description}</td>
                        <td className="num">{fmtQty(t.qty)}</td>
                        <td className="num">{fmtMoney(t.amount)}</td>
                        <td className="num text-ink-3">{t.amount > 0 ? `${(((t.amount - t.cost) / t.amount) * 100).toFixed(0)}%` : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="p-4">
                  <EmptyState title="Nothing sold yet" hint="Best sellers appear after the first day is entered." />
                </div>
              )}
            </Card>
          </>
        ) : null}
        {modes.serve ? (
          <>
            <Card title="Projects by due date" actions={<Link href="/projects" className="text-xs text-brand hover:underline">All projects</Link>} padded={false}>
              {projectRows.length ? (
                <table className="data">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Customer</th>
                      <th>Due</th>
                      <th className="num">Hours</th>
                      <th className="num">Budget</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...projectRows]
                      .sort((a, b) => (a.p.dueDate ?? "9999").localeCompare(b.p.dueDate ?? "9999"))
                      .slice(0, 10)
                      .map(({ p, customerName, s: ps }) => {
                        // Whichever is further gone, the money or the hours.
                        const used = [ps.budgetUsedPct, ps.hoursUsedPct].filter((x): x is number => x !== null);
                        const pct = used.length ? Math.max(...used) : null;
                        return (
                          <tr key={p.id}>
                            <td>
                              <Link href={`/projects/${p.id}`} className="font-medium text-brand hover:underline">
                                {p.number}
                              </Link>
                              <div className="text-xs text-ink-2">{p.name}</div>
                            </td>
                            <td>{customerName}</td>
                            <td className={p.dueDate && p.dueDate < s.date ? "font-medium text-bad" : ""}>{fmtDate(p.dueDate)}</td>
                            <td className="num">{fmtQty(ps.hours)}</td>
                            <td className={`num ${pct !== null && pct > 100 ? "font-medium text-bad" : pct !== null && pct > 85 ? "text-warn" : ""}`}>{pct === null ? "—" : `${pct.toFixed(0)}%`}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              ) : (
                <div className="p-4">
                  <EmptyState title="No open projects" hint="Create a project, or accept a quote into one." />
                </div>
              )}
            </Card>
            <Card title="Ready to invoice" actions={<Link href="/time" className="text-xs text-brand hover:underline">Time & expenses</Link>} padded={false}>
              {projectRows.some((r) => r.p.billing === "tm" && r.s.unbilled > 0) ? (
                <table className="data">
                  <tbody>
                    {projectRows
                      .filter((r) => r.p.billing === "tm" && r.s.unbilled > 0)
                      .sort((a, b) => b.s.unbilled - a.s.unbilled)
                      .slice(0, 8)
                      .map(({ p, customerName, s: ps }) => (
                        <tr key={p.id}>
                          <td>
                            <Link href={`/projects/${p.id}`} className="font-medium text-brand hover:underline">
                              {p.number}
                            </Link>{" "}
                            <span className="text-ink-2">{p.name}</span>
                            <div className="text-xs text-ink-3">{customerName}</div>
                          </td>
                          <td className="num font-medium">{fmtMoney(ps.unbilled)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              ) : (
                <div className="p-4">
                  <EmptyState title="Nothing unbilled" hint={timers.length ? `${timers.length} timer${timers.length > 1 ? "s" : ""} running.` : "Logged time and expenses show here until they are invoiced."} />
                </div>
              )}
            </Card>
          </>
        ) : null}
        {trader && short.lines.length ? (
          <Card title="On backorder" actions={<Link href="/orders/backorders" className="text-xs text-brand hover:underline">All backorders</Link>} padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Item</th>
                  <th className="num">Short</th>
                  <th>Coming</th>
                </tr>
              </thead>
              <tbody>
                {short.lines.slice(0, 6).map((l) => (
                  <tr key={l.lineId}>
                    <td>
                      <Link href={`/orders/${l.orderId}`} className="font-medium text-brand hover:underline">
                        {l.orderNumber}
                      </Link>
                      <div className="text-xs text-ink-3">{l.customerName}</div>
                    </td>
                    <td>{l.sku}</td>
                    <td className="num font-medium text-warn">{fmtQty(l.short)}</td>
                    <td className="text-xs">
                      {l.incoming[0] ? (
                        <>
                          <Link href={`/purchasing/${l.incoming[0].id}`} className="text-brand hover:underline">
                            {l.incoming[0].number}
                          </Link>{" "}
                          <span className={l.incoming[0].late ? "text-bad" : "text-ink-2"}>{l.incoming[0].date ? `${l.incoming[0].late ? "was due" : "due"} ${fmtDate(l.incoming[0].date)}` : "no date"}</span>
                        </>
                      ) : (
                        <span className="text-bad">nothing on order</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : null}
        {outside.length ? (
          <Card title="New orders from outside" actions={<Link href="/orders?status=draft" className="text-xs text-brand hover:underline">All drafts</Link>} padded={false}>
            <table className="data">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>From</th>
                  <th className="num">Value</th>
                </tr>
              </thead>
              <tbody>
                {outside.slice(0, 8).map((o) => (
                  <tr key={o.id}>
                    <td>
                      <Link href={`/orders/${o.id}`} className="text-brand hover:underline">
                        {o.number}
                      </Link>
                    </td>
                    <td>{o.customer}</td>
                    <td className="text-xs text-ink-2">
                      {SOURCE_WORDS[o.source] ?? o.source}
                      {o.customerPo ? ` · ${o.customerPo}` : ""}
                    </td>
                    <td className="num">{Number(o.subtotal) ? fmtMoney(o.subtotal) : "lines to add"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : null}
        {goods || s.openOrders.length ? (
          <Card title="Orders by promise date" actions={<Link href="/orders" className="text-xs text-brand hover:underline">All orders</Link>} padded={false}>
            {s.openOrders.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Customer</th>
                    <th>Promised</th>
                    <th>Status</th>
                    <th className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {s.openOrders.slice(0, 12).map((o) => {
                    const isLate = o.promisedDate && o.promisedDate < s.date;
                    return (
                      <tr key={o.id}>
                        <td>
                          <Link href={`/orders/${o.id}`} className="font-medium text-brand hover:underline">
                            {o.number}
                          </Link>
                        </td>
                        <td>{o.customerName}</td>
                        <td className={isLate ? "font-medium text-bad" : ""}>{fmtDate(o.promisedDate)}</td>
                        <td>
                          <StatusBadge status={o.status} />
                        </td>
                        <td className="num">{fmtMoney(o.subtotal)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div className="p-4">
                <EmptyState title="No open orders" hint="Confirm a quote or create a sales order to see it here." />
              </div>
            )}
          </Card>
        ) : null}
        {modes.make ? (
          <Card title="Work orders by due date" actions={<Link href="/schedule" className="text-xs text-brand hover:underline">Schedule board</Link>} padded={false}>
            {s.openWos.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>WO</th>
                    <th>Item</th>
                    <th className="num">Qty</th>
                    <th>Due</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {s.openWos.slice(0, 12).map((w) => (
                    <tr key={w.id}>
                      <td>
                        <Link href={`/work-orders/${w.id}`} className="font-medium text-brand hover:underline">
                          {w.number}
                        </Link>
                      </td>
                      <td>{w.sku}</td>
                      <td className="num">{fmtQty(w.qty)}</td>
                      <td className={w.dueDate && w.dueDate < s.date ? "font-medium text-bad" : ""}>{fmtDate(w.dueDate)}</td>
                      <td>
                        <StatusBadge status={w.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="p-4">
                <EmptyState title="Nothing on the floor" hint={`${s.clockedIn} people clocked in.`} />
              </div>
            )}
          </Card>
        ) : null}
        {goods || modes.retail ? (
          <Card title="What to buy" actions={<Link href="/purchasing/shortages" className="text-xs text-brand hover:underline">Full list</Link>} padded={false}>
            {s.shortages.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">On hand</th>
                    {anyDemand ? <th className="num">Demand</th> : null}
                    <th className="num">On order</th>
                    <th className="num">Buy</th>
                  </tr>
                </thead>
                <tbody>
                  {s.shortages.slice(0, 8).map((r) => (
                    <tr key={r.itemId}>
                      <td>
                        <Link href={`/items/${r.itemId}`} className="font-medium text-brand hover:underline">
                          {modes.make ? r.sku : r.name}
                        </Link>{" "}
                        {modes.make ? <span className="text-ink-3">{r.name}</span> : null}
                      </td>
                      <td className="num">{fmtQty(r.onHand)}</td>
                      {anyDemand ? <td className="num">{fmtQty(r.demand)}</td> : null}
                      <td className="num">{fmtQty(r.onOrder)}</td>
                      <td className="num font-medium">{fmtQty(r.suggestedQty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="p-4">
                <EmptyState title="Stock covers demand" hint="Reorder points and open work orders are all covered." />
              </div>
            )}
          </Card>
        ) : null}
        {goods ? (
          <Card title="Late orders" padded={false}>
            {s.late.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Customer</th>
                    <th>Promised</th>
                    <th className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {s.late.map((o) => (
                    <tr key={o.id}>
                      <td>
                        <Link href={`/orders/${o.id}`} className="font-medium text-brand hover:underline">
                          {o.number}
                        </Link>
                      </td>
                      <td>{o.customerName}</td>
                      <td className="text-bad">{fmtDate(o.promisedDate)}</td>
                      <td className="num">{fmtMoney(o.subtotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="p-4">
                <EmptyState title="Nothing late" hint="Every open order is still inside its promise date." />
              </div>
            )}
          </Card>
        ) : null}
        {tasksDue.length ? (
          <Card title={modes.make ? "Maintenance due" : "Cleaning and service due"} actions={<Link href="/maintenance" className="text-xs text-brand hover:underline">Maintenance</Link>} padded={false}>
            <table className="data">
              <tbody>
                {tasksDue.map(({ t, asset }) => (
                  <tr key={t.id}>
                    <td>
                      {t.name}
                      <div className="text-xs text-ink-3">{asset}</div>
                    </td>
                    <td className={`text-right ${t.nextDueAt && t.nextDueAt < s.date ? "font-medium text-bad" : "text-ink-2"}`}>{t.nextDueAt && t.nextDueAt < s.date ? `was due ${fmtDate(t.nextDueAt)}` : `due ${fmtDate(t.nextDueAt)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : null}
        <Card title={modes.make ? "Late from vendors" : "Late from suppliers"} padded={false}>
          {latePos.length ? (
            <table className="data">
              <thead>
                <tr>
                  <th>PO</th>
                  <th>Vendor</th>
                  <th>Item</th>
                  <th className="num">Open</th>
                  <th>Need by</th>
                </tr>
              </thead>
              <tbody>
                {latePos.slice(0, 10).map(({ po, line, vendorName, sku }) => (
                  <tr key={line.id}>
                    <td>
                      <Link href={`/purchasing/${po.id}`} className="font-medium text-brand hover:underline">
                        {po.number}
                      </Link>
                    </td>
                    <td>{vendorName}</td>
                    <td>{sku ?? line.description}</td>
                    <td className="num">{fmtQty(Number(line.qty) - Number(line.qtyReceived) - Number(line.qtyCancelled))}</td>
                    <td className="text-bad">{fmtDate(line.expectedDate) || "no date"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-4">
              <EmptyState title="No late purchase orders" hint="Every open PO line is inside its expected date." />
            </div>
          )}
        </Card>
        <Card title="Follow-ups due" padded={false}>
          {followUps.length ? (
            <table className="data">
              <tbody>
                {followUps.map(({ a, party }) => (
                  <tr key={a.id}>
                    <td className="text-xs text-ink-3">{fmtDateTime(a.dueAt)}</td>
                    <td>
                      <Link href={a.partyType === "customer" ? `/customers/${a.partyId}` : a.partyType === "vendor" ? `/vendors/${a.partyId}` : `/crm/${a.partyId}`} className="font-medium text-brand hover:underline">
                        {party}
                      </Link>
                      <div className="text-xs">{a.summary}</div>
                    </td>
                    <td className="text-right">
                      <form action={completeActivityAction} data-keep="accountant">
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="returnTo" value="/" />
                        <button type="submit" className="text-xs text-brand hover:underline">
                          Done
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-4">
              <EmptyState title="No follow-ups due" hint="Log a note with a date on a customer, vendor or lead to see it here." />
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
