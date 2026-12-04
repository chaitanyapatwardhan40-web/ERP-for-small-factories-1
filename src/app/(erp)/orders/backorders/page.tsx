import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { backorders } from "@/modules/sales/backorders";
import { Badge, Card, EmptyState, PageHeader, Stat } from "@/components/ui/page";
import { LinkButton } from "@/components/ui/button";
import { fmtDate, fmtMoney, fmtQty, today } from "@/lib/money";

export const metadata = { title: "Backorders" };

export default async function BackordersPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const t = today();
  const { lines, items } = await backorders(db, ctx.orgId, t);
  const customers = new Set(lines.map((l) => l.customerId)).size;
  const held = lines.reduce((s, l) => s + l.short * l.unitPrice, 0);
  const notOrdered = items.filter((i) => i.toBuy > 0);
  const late = items.filter((i) => i.late).length;
  return (
    <>
      <PageHeader
        title="Backorders"
        description="Confirmed orders the shelf cannot fill yet, in the order they were promised."
        crumbs={[{ href: "/orders", label: "Sales orders" }]}
        actions={
          <LinkButton href="/purchasing/shortages" variant="secondary">
            What to buy
          </LinkButton>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Lines short" value={lines.length} tone={lines.length ? "warn" : "good"} hint={lines.length ? `${customers} customer${customers === 1 ? "" : "s"} waiting` : "everything confirmed can ship"} />
        <Stat label="Sales held up" value={fmtMoney(held)} hint="short quantity at the order price" />
        <Stat label="Not on order yet" value={notOrdered.length} tone={notOrdered.length ? "bad" : "good"} hint={notOrdered.length ? "items with nothing coming to cover them" : "every shortage has a purchase order"} />
        <Stat label="Waiting on a late delivery" value={late} tone={late ? "bad" : undefined} hint={late ? "chase the supplier" : "nothing overdue"} />
      </div>
      {lines.length ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Lines waiting for stock" padded={false} className="lg:col-span-2">
            <table className="data">
              <thead>
                <tr>
                  <th>Promised</th>
                  <th>Order</th>
                  <th>Item</th>
                  <th className="num">Open</th>
                  <th className="num">Can ship</th>
                  <th className="num">Short</th>
                  <th>Coming</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.lineId}>
                    <td className={l.promisedDate && l.promisedDate < t ? "text-bad" : ""}>{l.promisedDate ? fmtDate(l.promisedDate) : "—"}</td>
                    <td>
                      <Link href={`/orders/${l.orderId}`} className="font-medium text-brand hover:underline">
                        {l.orderNumber}
                      </Link>
                      <div className="text-xs text-ink-3">{l.customerName}</div>
                    </td>
                    <td>
                      <Link href={`/items/${l.itemId}`} className="text-brand hover:underline">
                        {l.sku}
                      </Link>
                      <div className="text-xs text-ink-3">{l.name}</div>
                    </td>
                    <td className="num">{fmtQty(l.open)}</td>
                    <td className="num">{l.canShip > 0 ? fmtQty(l.canShip) : "—"}</td>
                    <td className="num font-semibold text-warn">{fmtQty(l.short)}</td>
                    <td>
                      {l.incoming.length ? (
                        l.incoming.slice(0, 2).map((i) => (
                          <div key={`${i.kind}-${i.id}`} className="text-xs">
                            <Link href={i.kind === "po" ? `/purchasing/${i.id}` : `/work-orders/${i.id}`} className="font-medium text-brand hover:underline">
                              {i.number}
                            </Link>{" "}
                            {fmtQty(i.qty)} {i.date ? <span className={i.late ? "text-bad" : "text-ink-2"}>{i.late ? `was due ${fmtDate(i.date)}` : `due ${fmtDate(i.date)}`}</span> : <span className="text-ink-3">no date</span>}
                          </div>
                        ))
                      ) : (
                        <Badge tone="bad">nothing on order</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <div className="space-y-4">
            <Card title="By item" padded={false}>
              <table className="data">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Short</th>
                    <th className="num">On order</th>
                    <th className="num">Still to buy</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.itemId}>
                      <td>
                        <Link href={`/items/${i.itemId}`} className="font-medium text-brand hover:underline">
                          {i.sku}
                        </Link>
                        {i.nextDate ? <div className={`text-xs ${i.late ? "text-bad" : "text-ink-3"}`}>{i.late ? `late since ${fmtDate(i.nextDate)}` : `next in ${fmtDate(i.nextDate)}`}</div> : null}
                      </td>
                      <td className="num">{fmtQty(i.short)}</td>
                      <td className="num">{fmtQty(i.onOrder)}</td>
                      <td className={`num ${i.toBuy > 0 ? "font-semibold text-bad" : "text-ink-3"}`}>{i.toBuy > 0 ? fmtQty(i.toBuy) : "covered"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card title="How this works">
              <ul className="list-inside list-disc space-y-1 text-sm text-ink-2">
                <li>Stock goes to the earliest promise first. A line is short only by what is left after earlier lines have taken their share.</li>
                <li>
                  Ship what you have: on the order, <span className="text-ink">Pack a shipment</span> with the quantity on the shelf. The rest stays open here.
                </li>
                <li>
                  <span className="text-ink">What to buy</span> raises one purchase order per supplier for everything short. Receiving it clears the line from this list.
                </li>
              </ul>
            </Card>
          </div>
        </div>
      ) : (
        <EmptyState title="Nothing on backorder" hint="Every confirmed order line can ship from what is on the shelf." action={<LinkButton href="/orders?status=confirmed">Confirmed orders</LinkButton>} />
      )}
    </>
  );
}
