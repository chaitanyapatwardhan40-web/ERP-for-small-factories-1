import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { listDailySales, retailSummary } from "@/modules/retail/service";
import { Card, EmptyState, PageHeader, Stat, StatusBadge } from "@/components/ui/page";
import { LinkButton } from "@/components/ui/button";
import { fmtDate, fmtMoney, fmtQty } from "@/lib/money";

export const metadata = { title: "Daily sales" };

export default async function DailySalesPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const [rows, week, month] = await Promise.all([listDailySales(db, ctx.orgId), retailSummary(db, ctx.orgId, 7), retailSummary(db, ctx.orgId, 30)]);
  const max = Math.max(1, ...month.byDay.map((d) => d.revenue));
  return (
    <>
      <PageHeader title="Daily sales" description="One entry per day from the till's end-of-day summary." actions={<LinkButton href="/sales/new">Enter a day</LinkButton>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Last 7 days" value={fmtMoney(week.revenue)} hint={`${fmtMoney(week.avgPerDay)} a day over ${week.daysWithSales} days`} />
        <Stat label="Last 30 days" value={fmtMoney(month.revenue)} hint={`${fmtMoney(month.avgPerDay)} a day`} />
        <Stat label="Gross margin, 30 days" value={month.marginPct === null ? "—" : `${month.marginPct.toFixed(0)}%`} hint={`${fmtMoney(month.cogs)} of stock used`} tone={month.marginPct !== null && month.marginPct < 55 ? "warn" : undefined} />
        <Stat label="Last day entered" value={month.last ? fmtDate(month.last.saleDate) : "—"} hint={month.last ? fmtMoney(month.last.subtotal) : "nothing yet"} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {month.byDay.length ? (
            <Card title="Sales by day, last 30 days">
              <div className="flex h-28 items-end gap-[3px]">
                {month.byDay.map((d) => (
                  <div key={d.date} className="group flex h-full flex-1 items-end" title={`${fmtDate(d.date)} · ${fmtMoney(d.revenue)}`}>
                    <div className="w-full rounded-t bg-brand/70 group-hover:bg-brand" style={{ height: `${Math.max(3, (d.revenue / max) * 100)}%` }} />
                  </div>
                ))}
              </div>
              <div className="mt-1 flex justify-between text-[11px] text-ink-3">
                <span>{fmtDate(month.byDay[0].date)}</span>
                <span>{fmtDate(month.byDay[month.byDay.length - 1].date)}</span>
              </div>
            </Card>
          ) : null}
          {rows.length ? (
            <Card padded={false}>
              <table className="data">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Entry</th>
                    <th className="num">Sales</th>
                    <th className="num">Tax</th>
                    <th className="num">Stock used</th>
                    <th className="num">Margin</th>
                    <th className="num">Till</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => {
                    const margin = Number(s.subtotal) > 0 ? ((Number(s.subtotal) - Number(s.cogs)) / Number(s.subtotal)) * 100 : null;
                    const v = Number(s.cashVariance);
                    return (
                      <tr key={s.id}>
                        <td>{fmtDate(s.saleDate)}</td>
                        <td>
                          <Link href={`/sales/${s.id}`} className="font-medium text-brand hover:underline">
                            {s.number}
                          </Link>
                          {s.notes ? <div className="max-w-64 truncate text-xs text-ink-3" title={s.notes}>{s.notes}</div> : null}
                        </td>
                        <td className="num">{fmtMoney(s.subtotal)}</td>
                        <td className="num">{fmtMoney(s.tax)}</td>
                        <td className="num">{fmtMoney(s.cogs)}</td>
                        <td className="num">{margin === null ? "—" : `${margin.toFixed(0)}%`}</td>
                        <td className={`num ${v < 0 ? "text-bad" : v > 0 ? "text-warn" : "text-ink-3"}`}>{v === 0 ? "even" : `${v > 0 ? "+" : ""}${fmtMoney(v)}`}</td>
                        <td>
                          <StatusBadge status={s.status} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          ) : (
            <EmptyState title="No days entered yet" hint="At close, enter how many of each item sold and what the till took." action={<LinkButton href="/sales/new">Enter a day</LinkButton>} />
          )}
        </div>
        <div className="space-y-4">
          <Card title="Best sellers, 30 days" padded={false}>
            {month.top.length ? (
              <table className="data">
                <tbody>
                  {month.top.map((t) => (
                    <tr key={t.itemId ?? t.description}>
                      <td>
                        {t.itemId ? (
                          <Link href={`/items/${t.itemId}`} className="text-brand hover:underline">
                            {t.description}
                          </Link>
                        ) : (
                          t.description
                        )}
                        <div className="text-xs text-ink-3">{fmtQty(t.qty)} sold</div>
                      </td>
                      <td className="num">
                        {fmtMoney(t.amount)}
                        <div className="text-xs text-ink-3">{t.amount > 0 ? `${(((t.amount - t.cost) / t.amount) * 100).toFixed(0)}% margin` : ""}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">Nothing sold yet.</p>
            )}
          </Card>
          <Card title="How this works">
            <ul className="list-inside list-disc space-y-1 text-sm text-ink-2">
              <li>This is not a till. Keep the till you have; at close, enter the day&apos;s counts here once.</li>
              <li>An item with a recipe uses up its ingredients; a bought-in item uses up itself. What to buy follows.</li>
              <li>Sales, tax, the money taken and the stock used post to the books in the same step.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
