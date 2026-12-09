import { cookies } from "next/headers";
import Link from "@/components/ui/link";
import { getDb } from "@/lib/db";
import { Badge, Card, StatusBadge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Textarea } from "@/components/ui/fields";
import { fmtDate, fmtMoney, today } from "@/lib/money";
import { PORTAL_COOKIE } from "@/modules/portal/token";
import { portalOverview, portalWho } from "@/modules/portal/service";
import { requestPortalLinkAction, uploadPortalPoAction } from "@/modules/portal/actions";
import { TRACKING_WORDS } from "@/modules/labels/easypost";
import { fenced } from "@/lib/db/fence";

/** A PO sent here is read once the customer has their answer, which can take most of a minute. */
export const maxDuration = 60;

export default async function PortalHome({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  const sp = await searchParams;
  const db = await getDb();
  const who = await portalWho(db, (await cookies()).get(PORTAL_COOKIE)?.value);
  if (!who) {
    return (
      <div className="mx-auto max-w-md">
        <h1 className="text-xl font-semibold">Your orders, tracking and invoices</h1>
        <p className="mt-2 text-sm text-ink-2">Type the email address you get our invoices at. We will send you a link that signs you in; no password to remember.</p>
        {sp.expired ? <p className="mt-3 rounded border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn">That link has been used or has run out. Ask for a new one below.</p> : null}
        <div className="mt-5 rounded border border-line bg-white p-5">
          <ActionForm action={requestPortalLinkAction} className="space-y-3">
            <Field label="Email">
              <Input name="email" type="email" required autoComplete="email" placeholder="you@yourcompany.com" />
            </Field>
            <SubmitButton className="w-full">Send me a sign-in link</SubmitButton>
          </ActionForm>
        </div>
      </div>
    );
  }
  const o = await fenced(db, who.orgId, (tx) => portalOverview(tx, who.orgId, who.customer.id));
  const openOrders = o.orders.filter((x) => !["shipped", "invoiced", "closed"].includes(x.status));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{who.customer.name}</h1>
          <p className="text-sm text-ink-2">
            {o.owed > 0 ? `${fmtMoney(o.owed)} open${o.overdue ? `, ${o.overdue} overdue` : ""}.` : "Nothing owed. Thank you."}{" "}
            <a href={o.statement} className="text-brand hover:underline">
              Statement
            </a>
          </p>
        </div>
      </div>
      <Card title="Orders" padded={false}>
        {o.orders.length ? (
          <table className="data">
            <thead>
              <tr>
                <th>Order</th>
                <th>Your PO</th>
                <th>Ordered</th>
                <th>Promised</th>
                <th>Status</th>
                <th className="num">Value</th>
              </tr>
            </thead>
            <tbody>
              {(openOrders.length ? openOrders : o.orders.slice(0, 5)).map((x) => (
                <tr key={x.id}>
                  <td>
                    <Link href={x.href} className="text-brand hover:underline">
                      {x.number}
                    </Link>
                  </td>
                  <td>{x.customerPo}</td>
                  <td>{fmtDate(x.orderDate)}</td>
                  <td>{fmtDate(x.promisedDate)}</td>
                  <td>{x.status === "draft" ? <Badge tone="warn">received</Badge> : <StatusBadge status={x.status} />}</td>
                  <td className="num">{Number(x.subtotal) ? fmtMoney(x.subtotal) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="p-4 text-sm text-ink-3">No orders yet.</p>
        )}
      </Card>
      <div className="grid gap-5 md:grid-cols-2">
        <Card title="Shipments" padded={false}>
          {o.shipments.length ? (
            <ul className="divide-y divide-line text-sm">
              {o.shipments.map((s) => (
                <li key={s.id} className="px-4 py-2.5">
                  <div className="flex justify-between gap-2">
                    <span>
                      {s.number} · order {s.orderNumber}
                    </span>
                    <span className="text-ink-3">{fmtDate(s.shippedAt)}</span>
                  </div>
                  <div className="text-ink-2">
                    {s.label ? `${s.label.carrier} ${s.label.service}` : s.carrier}{" "}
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
            <p className="p-4 text-sm text-ink-3">Nothing shipped yet.</p>
          )}
        </Card>
        <Card title="Invoices" padded={false}>
          {o.invoices.length ? (
            <ul className="divide-y divide-line text-sm">
              {o.invoices.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <span>
                    <a href={i.href} className="text-brand hover:underline">
                      {i.number}
                    </a>{" "}
                    <span className="text-ink-3">
                      · {fmtDate(i.issueDate)}
                      {i.status === "issued" ? ` · due ${fmtDate(i.dueDate)}` : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    {i.status === "issued" ? (
                      <span className={i.dueDate < today() ? "font-medium text-bad" : ""}>{fmtMoney(i.open)}</span>
                    ) : (
                      <Badge tone="good">paid</Badge>
                    )}
                    {i.status === "issued" && i.payLinkUrl ? (
                      <a href={i.payLinkUrl} className="rounded bg-brand px-2 py-1 text-xs font-medium text-white hover:bg-brand-dark">
                        Pay
                      </a>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-4 text-sm text-ink-3">No invoices.</p>
          )}
        </Card>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <Card title="Send us a purchase order">
          <ActionForm action={uploadPortalPoAction} className="space-y-3">
            <Field label="Your PO number">
              <Input name="poNumber" required />
            </Field>
            <Field label="The PO" hint="PDF, picture or spreadsheet, up to 10 MB.">
              <Input name="file" type="file" required accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.xlsx,.xls,.csv" />
            </Field>
            <Field label="Needed by (optional)">
              <Input name="neededBy" type="date" />
            </Field>
            <Field label="Anything we should know (optional)">
              <Textarea name="note" rows={2} />
            </Field>
            <SubmitButton>Send</SubmitButton>
          </ActionForm>
        </Card>
        <Card title="Quotes" padded={false}>
          {o.quotes.length ? (
            <ul className="divide-y divide-line text-sm">
              {o.quotes.map((q) => (
                <li key={q.id} className="flex justify-between px-4 py-2.5">
                  <a href={q.href} className="text-brand hover:underline">
                    {q.number}
                  </a>
                  <span className="text-ink-3">
                    {fmtMoney(q.subtotal)} · valid to {fmtDate(q.validUntil)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-4 text-sm text-ink-3">No open quotes.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
