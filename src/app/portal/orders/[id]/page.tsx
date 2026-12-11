import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import Link from "@/components/ui/link";
import { getDb } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { Badge, Card, StatusBadge } from "@/components/ui/page";
import { fmtDate, fmtMoney, fmtQty, fmtUnitPrice } from "@/lib/money";
import { PORTAL_COOKIE } from "@/modules/portal/token";
import { portalOrder, portalWho } from "@/modules/portal/service";
import { TRACKING_WORDS } from "@/modules/labels/easypost";
import { fenced } from "@/lib/db/fence";

export default async function PortalOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const db = await getDb();
  const who = await portalWho(db, (await cookies()).get(PORTAL_COOKIE)?.value);
  if (!who) redirect("/portal");
  const d = await fenced(db, who.orgId, (tx) => portalOrder(tx, who.orgId, who.customer.id, id));
  if (!d) notFound();
  const o = d.order;
  return (
    <div className="space-y-5">
      <Link href="/portal" className="text-sm text-ink-2 hover:text-ink">
        ← All orders
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Order {o.number}</h1>
          <p className="text-sm text-ink-2">
            {o.customerPo ? `Your PO ${o.customerPo} · ` : ""}ordered {fmtDate(o.orderDate)}
            {o.promisedDate ? ` · promised ${fmtDate(o.promisedDate)}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {o.status === "draft" ? <Badge tone="warn">received, not confirmed yet</Badge> : <StatusBadge status={o.status} />}
          {d.lines.length ? (
            <a href={d.print} className="text-sm text-brand hover:underline">
              Print
            </a>
          ) : null}
        </div>
      </div>
      <Card title="Lines" padded={false}>
        {d.lines.length ? (
          <table className="data">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Ordered</th>
                <th className="num">Shipped</th>
                <th className="num">Price</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.description}</td>
                  <td className="num">{fmtQty(l.qty)}</td>
                  <td className="num">{fmtQty(l.qtyShipped)}</td>
                  <td className="num">{fmtUnitPrice(l.unitPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="p-4 text-sm text-ink-2">We have your PO{d.files.length ? ` (${d.files.map((f) => f.filename).join(", ")})` : ""} and are entering it. The lines show here once it is confirmed.</p>
        )}
      </Card>
      <div className="grid gap-5 md:grid-cols-2">
        <Card title="Shipments" padded={false}>
          {d.shipments.length ? (
            <ul className="divide-y divide-line text-sm">
              {d.shipments.map((s) => (
                <li key={s.id} className="px-4 py-2.5">
                  <div>
                    {s.number} · {fmtDate(s.shippedAt)}
                  </div>
                  <div className="text-ink-2">
                    {s.label ? `${s.label.carrier} ${s.label.service} ` : s.carrier ? `${s.carrier} ` : ""}
                    {s.label?.trackingUrl ? (
                      <a href={s.label.trackingUrl} target="_blank" rel="noreferrer" className="font-mono text-brand hover:underline">
                        {s.label.trackingCode}
                      </a>
                    ) : (
                      <span className="font-mono">{s.label?.trackingCode ?? s.tracking}</span>
                    )}
                  </div>
                  {s.label?.trackingStatus ? <div className="text-xs text-ink-3">{TRACKING_WORDS[s.label.trackingStatus] ?? s.label.trackingStatus}</div> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-4 text-sm text-ink-3">Not shipped yet.</p>
          )}
        </Card>
        <Card title="Invoices" padded={false}>
          {d.invoices.length ? (
            <ul className="divide-y divide-line text-sm">
              {d.invoices.map((i) => (
                <li key={i.id} className="flex justify-between px-4 py-2.5">
                  <a href={i.href} className="text-brand hover:underline">
                    {i.number}
                  </a>
                  <span>{i.status === "issued" ? `${fmtMoney(i.open)} due ${fmtDate(i.dueDate)}` : <Badge tone="good">paid</Badge>}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-4 text-sm text-ink-3">Not invoiced yet.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
