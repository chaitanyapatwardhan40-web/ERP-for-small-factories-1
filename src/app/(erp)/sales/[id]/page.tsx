import Link from "@/components/ui/link";
import { uuidOr404 } from "@/lib/ids";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { requireOrg, can } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { dailySaleLines, dailySales, journalEntries } from "@/lib/db/schema";
import { Card, DL, PageHeader, Stat, StatusBadge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { voidDailySaleAction } from "@/modules/retail/actions";
import { fmtDate, fmtDateTime, fmtMoney, fmtQty } from "@/lib/money";

export default async function DailySalePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [s] = await db.select().from(dailySales).where(and(eq(dailySales.id, id), eq(dailySales.orgId, ctx.orgId)));
  if (!s) notFound();
  const [lines, entries] = await Promise.all([
    db.select().from(dailySaleLines).where(eq(dailySaleLines.saleId, s.id)).orderBy(asc(dailySaleLines.lineNo)),
    db.select().from(journalEntries).where(and(eq(journalEntries.orgId, ctx.orgId), eq(journalEntries.sourceType, "daily_sale"), eq(journalEntries.sourceId, s.id))).orderBy(asc(journalEntries.number)),
  ]);
  const margin = Number(s.subtotal) > 0 ? ((Number(s.subtotal) - Number(s.cogs)) / Number(s.subtotal)) * 100 : null;
  const v = Number(s.cashVariance);
  return (
    <>
      <PageHeader
        title={`${s.number} · ${fmtDate(s.saleDate)}`}
        description={
          <span className="flex items-center gap-2">
            <StatusBadge status={s.status} />
            <span>{lines.reduce((n, l) => n + Number(l.qty), 0)} items sold</span>
          </span>
        }
        crumbs={[{ href: "/sales", label: "Daily sales" }]}
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Sales" value={fmtMoney(s.subtotal)} hint={`${fmtMoney(s.tax)} tax on top`} />
        <Stat label="Stock used" value={fmtMoney(s.cogs)} hint="at average cost" />
        <Stat label="Gross margin" value={margin === null ? "—" : `${margin.toFixed(0)}%`} hint={fmtMoney(Number(s.subtotal) - Number(s.cogs))} tone={margin !== null && margin < 55 ? "warn" : "good"} />
        <Stat label="Till" value={v === 0 ? "Even" : `${v > 0 ? "+" : ""}${fmtMoney(v)}`} hint={v === 0 ? "matches the count" : v < 0 ? "short" : "over"} tone={v < 0 ? "bad" : v > 0 ? "warn" : "good"} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="What sold" padded={false} className="lg:col-span-2">
          <table className="data">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Qty</th>
                <th className="num">Price</th>
                <th className="num">Sales</th>
                <th className="num">Stock used</th>
                <th className="num">Margin</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td>
                    {l.itemId ? (
                      <Link href={`/items/${l.itemId}`} className="text-brand hover:underline">
                        {l.description}
                      </Link>
                    ) : (
                      l.description
                    )}
                  </td>
                  <td className="num">{fmtQty(l.qty)}</td>
                  <td className="num">{fmtMoney(l.unitPrice)}</td>
                  <td className="num">{fmtMoney(l.amount)}</td>
                  <td className="num">{fmtMoney(l.cost)}</td>
                  <td className="num">{Number(l.amount) > 0 ? `${(((Number(l.amount) - Number(l.cost)) / Number(l.amount)) * 100).toFixed(0)}%` : "—"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3} className="text-right font-medium">
                  Total
                </td>
                <td className="num font-semibold">{fmtMoney(s.subtotal)}</td>
                <td className="num font-semibold">{fmtMoney(s.cogs)}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </Card>
        <div className="space-y-4">
          <Card title="Money taken">
            <DL
              rows={[
                ["Cash", fmtMoney(s.cash)],
                ["Card", fmtMoney(s.card)],
                ["Other", Number(s.other) ? fmtMoney(s.other) : null],
                ["Taken", fmtMoney(Number(s.cash) + Number(s.card) + Number(s.other))],
                ["Should be", fmtMoney(s.total)],
                ["Posted", s.postedAt ? fmtDateTime(s.postedAt) : null],
                ["Notes", s.notes],
              ]}
            />
          </Card>
          <Card title="In the books" padded={false}>
            {entries.length ? (
              <table className="data">
                <tbody>
                  {entries.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link href={`/books/${e.id}`} className="font-medium text-brand hover:underline">
                          {e.number}
                        </Link>
                      </td>
                      <td className="text-xs text-ink-2">{e.memo}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">Not posted.</p>
            )}
          </Card>
          {s.status === "posted" && can(ctx.role, "books.edit") ? (
            <Card title="Void this day">
              <ActionForm action={voidDailySaleAction} className="flex gap-2">
                <input type="hidden" name="id" value={s.id} />
                <Input name="reason" placeholder="Reason" required />
                <SubmitButton variant="danger">Void</SubmitButton>
              </ActionForm>
              <p className="mt-2 text-xs text-ink-3">Reverses the entries and puts the stock back; enter the day again with the right counts.</p>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
