import Link from "@/components/ui/link";
import { uuidOr404 } from "@/lib/ids";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { customers, items, orgs, salesOrderLines, salesOrders, shipmentLines, shipments } from "@/lib/db/schema";
import { Card, DL, PageHeader, StatusBadge } from "@/components/ui/page";
import { Button, LinkButton } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { deleteShipmentAction, invoiceShipmentAction, shipShipmentAction, updateShipmentAction } from "@/modules/shipping/actions";
import { formatAddress, usableAddress } from "@/lib/forms";
import { fmtDate, fmtDateTime, fmtMoney, fmtQty, today } from "@/lib/money";
import { serialWords } from "@/modules/contract/serials";
import { labelMode, labelSetup, scanned } from "@/modules/labels/service";
import { voidLabelAction } from "@/modules/labels/actions";
import { TRACKING_WORDS } from "@/modules/labels/easypost";
import { LabelBuyer } from "@/components/labels/label-buyer";
import { messagesFor, describeMessage, paperworkToken } from "@/modules/messages/service";
import { shipmentPaperwork } from "@/modules/trace/service";
import { PaperworkCard } from "@/components/trace/paperwork-card";
import { can } from "@/lib/tenancy";

export default async function ShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [row] = await db
    .select({ s: shipments, order: salesOrders, customer: customers })
    .from(shipments)
    .innerJoin(salesOrders, eq(salesOrders.id, shipments.orderId))
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .where(and(eq(shipments.id, id), eq(shipments.orgId, ctx.orgId)));
  if (!row) notFound();
  const { s, order, customer } = row;
  const lines = await db
    .select({ l: shipmentLines, sku: items.sku, description: salesOrderLines.description, unitPrice: salesOrderLines.unitPrice })
    .from(shipmentLines)
    .innerJoin(items, eq(items.id, shipmentLines.itemId))
    .innerJoin(salesOrderLines, eq(salesOrderLines.id, shipmentLines.orderLineId))
    .where(eq(shipmentLines.shipmentId, s.id));
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  const value = lines.reduce((sum, l) => sum + Number(l.l.qty) * Number(l.unitPrice), 0);
  const setup = await labelSetup(db, ctx.orgId, s.id);
  const mode = await labelMode(db, ctx.orgId);
  const label = setup.live;
  const allNotices = await messagesFor(db, ctx.orgId, "shipment", s.id);
  const notices = allNotices.filter((m) => m.kind !== "paperwork").slice(0, 3);
  const paper = await shipmentPaperwork(db, ctx.orgId, s.id);
  const mayShip = can(ctx.role, "inventory.edit");
  return (
    <>
      <PageHeader
        title={s.number}
        description={
          <span className="flex items-center gap-2">
            <StatusBadge status={s.status} />
            <span>
              {customer.name} · order{" "}
              <Link href={`/orders/${order.id}`} className="text-brand hover:underline">
                {order.number}
              </Link>
              {s.shippedAt ? ` · shipped ${fmtDateTime(s.shippedAt)}` : ""}
            </span>
          </span>
        }
        crumbs={[{ href: "/shipments", label: "Shipments" }]}
        actions={
          <>
            <LinkButton href={`/print/packlist/${s.id}`} variant="secondary">
              Pack list
            </LinkButton>
            <LinkButton href={`/print/coc/${s.id}`} variant="secondary">
              Cert of conformance
            </LinkButton>
            {s.status === "draft" && mayShip ? (
              <ActionForm action={shipShipmentAction}>
                <input type="hidden" name="id" value={s.id} />
                <SubmitButton>Ship now</SubmitButton>
              </ActionForm>
            ) : null}
            {s.invoiceId ? <LinkButton href={`/invoices/${s.invoiceId}`}>Open invoice</LinkButton> : null}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
        <Card title="Contents" padded={false}>
          <table className="data">
            <thead>
              <tr>
                <th>Item</th>
                <th>Description</th>
                <th className="num">Qty</th>
                <th>Lot</th>
                <th className="num">Value</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.l.id}>
                  <td>{l.sku}</td>
                  <td>
                    {l.description}
                    {paper?.lines.find((x) => x.lineId === l.l.id)?.serials.length ? (
                      <div className="text-xs text-ink-2" data-serials>
                        Serial numbers: {serialWords(paper.lines.find((x) => x.lineId === l.l.id)?.serials ?? [])}
                      </div>
                    ) : null}
                  </td>
                  <td className="num">{fmtQty(l.l.qty)}</td>
                  <td>{paper?.lines.find((x) => x.lineId === l.l.id)?.lots.join(", ") || l.l.lotNumber}</td>
                  <td className="num">{fmtMoney(Number(l.l.qty) * Number(l.unitPrice))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4} className="text-right font-medium">
                  Total
                </td>
                <td className="num font-semibold">{fmtMoney(value)}</td>
              </tr>
            </tfoot>
          </table>
        </Card>
        {paper ? (
          <PaperworkCard
            shipmentId={s.id}
            paper={paper}
            publicHref={`/d/${paperworkToken(ctx.orgId, s.id)}`}
            customerEmail={customer.email}
            sent={allNotices.filter((m) => m.kind === "paperwork").slice(0, 3).map(describeMessage)}
            maySend={can(ctx.role, "sales.edit")}
          />
        ) : null}
        </div>
        <div className="space-y-4">
          <Card title="Shipping label">
            {label ? (
              <div className="space-y-2 text-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {label.carrier} {label.service}
                  </span>
                  <span className="tabular-nums">{fmtMoney(label.rate)}</span>
                </div>
                <div>
                  Tracking{" "}
                  {label.trackingUrl ? (
                    <a href={label.trackingUrl} target="_blank" rel="noreferrer" className="font-mono text-brand hover:underline">
                      {label.trackingCode}
                    </a>
                  ) : (
                    <span className="font-mono">{label.trackingCode}</span>
                  )}
                </div>
                <div className="text-ink-2">
                  {label.status === "voiding" ? "Void asked for; the carrier refunds it in a few days" : (TRACKING_WORDS[label.trackingStatus ?? "unknown"] ?? label.trackingStatus)}
                  {label.estDelivery && label.trackingStatus !== "delivered" ? ` · expected ${fmtDate(label.estDelivery)}` : ""}
                  {label.trackingAt ? <span className="text-ink-3"> · {fmtDateTime(label.trackingAt)}</span> : null}
                </div>
                {label.test ? <div className="text-xs text-warn">Bought with a test key: not valid for shipping, nothing was charged.</div> : null}
                {label.provider === "sample" ? <div className="text-xs text-warn">Sample label: not valid for shipping.</div> : null}
                {label.notifyCustomer && !label.notifiedAt && setup.notifyTo ? <div className="text-xs text-ink-3">Tracking goes to {setup.notifyTo} when it ships</div> : null}
                {label.status === "bought" ? (
                  <div className="flex gap-2 pt-1">
                    <a href={label.labelUrl ?? `/api/labels/${label.id}`} target="_blank" rel="noreferrer" className="inline-flex h-8 flex-1 items-center justify-center rounded bg-brand px-3 text-sm font-medium text-white hover:bg-brand-dark">
                      Print label
                    </a>
                    {mayShip && !scanned(label) ? (
                      <ActionForm action={voidLabelAction}>
                        <input type="hidden" name="labelId" value={label.id} />
                        <input type="hidden" name="shipmentId" value={s.id} />
                        <SubmitButton variant="secondary" size="sm">
                          Void
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : mode === "off" ? (
              <p className="text-sm text-ink-2">
                Buy UPS, FedEx and USPS labels here once EasyPost is connected in{" "}
                <Link href="/settings/connections" className="text-brand hover:underline">
                  Settings → Connections
                </Link>
                . Until then, type the carrier and tracking number below.
              </p>
            ) : mayShip ? (
              <LabelBuyer shipmentId={s.id} parcel={setup.parcel} notifyTo={setup.notifyTo} chargeDefault={setup.chargeCustomer} invoiced={!!s.invoiceId} sample={mode === "sample"} />
            ) : (
              <p className="text-sm text-ink-3">No label yet.</p>
            )}
            {setup.history.length ? (
              <div className="mt-3 border-t border-line pt-2 text-xs text-ink-3">
                {setup.history.map((h) => (
                  <div key={h.id}>
                    {h.carrier} {h.service} {h.trackingCode} · {h.status === "void_refused" ? "refund refused" : `voided ${fmtDate(h.voidedAt)}`}
                  </div>
                ))}
              </div>
            ) : null}
            {notices.length ? (
              <div className="mt-3 border-t border-line pt-2 text-xs text-ink-3">
                {notices.map((m) => (
                  <div key={m.id}>
                    {m.kind === "shipment" ? "Tracking email: " : ""}
                    {describeMessage(m)}
                  </div>
                ))}
              </div>
            ) : null}
          </Card>
          <Card title="Details">
            <DL
              rows={[
                ["Ship to", formatAddress(usableAddress(s.shipTo) ?? usableAddress(customer.shippingAddress) ?? usableAddress(customer.billingAddress)).join(", ") || null],
                ["Carrier", s.carrier],
                ["Tracking", s.tracking],
                ["Packages", s.packages],
                ["Weight", Number(s.weight) ? `${fmtQty(s.weight)} lb` : null],
                ["Freight charge", Number(s.freightCharge) ? fmtMoney(s.freightCharge) : null],
                ["Notes", s.notes],
              ]}
            />
          </Card>
          <Card title="Update details">
            {/* Buying or voiding a label rewrites carrier, tracking and weight: start the form again from them. */}
            <ActionForm key={label ? `${label.id}-${label.status}` : "no-label"} action={updateShipmentAction} className="space-y-2">
              <input type="hidden" name="id" value={s.id} />
              <div className="grid grid-cols-2 gap-2">
                <Input name="carrier" placeholder="Carrier" defaultValue={s.carrier ?? ""} />
                <Input name="tracking" placeholder="Tracking #" defaultValue={s.tracking ?? ""} />
                <Input name="packages" type="number" min="1" placeholder="Packages" defaultValue={s.packages} />
                <Input name="weight" type="number" step="0.01" min="0" placeholder="Weight lb" defaultValue={Number(s.weight) ? String(s.weight) : ""} />
                {!s.invoiceId ? <Input name="freightCharge" type="number" step="0.01" min="0" placeholder="Freight" defaultValue={Number(s.freightCharge) ? String(s.freightCharge) : ""} /> : null}
              </div>
              <Input name="notes" placeholder="Notes" defaultValue={s.notes ?? ""} />
              <SubmitButton variant="secondary" className="w-full">
                Save
              </SubmitButton>
            </ActionForm>
          </Card>
          {s.status === "draft" ? (
            <form action={deleteShipmentAction}>
              <input type="hidden" name="id" value={s.id} />
              <input type="hidden" name="orderId" value={order.id} />
              <Button type="submit" variant="danger" className="w-full">
                Delete draft shipment
              </Button>
            </form>
          ) : null}
          {s.status === "shipped" && !s.invoiceId ? (
            <Card title="Invoice this shipment">
              <ActionForm action={invoiceShipmentAction} className="space-y-2">
                <input type="hidden" name="shipmentId" value={s.id} />
                <Input name="issueDate" type="date" defaultValue={today()} />
                <Input name="taxRatePct" type="number" step="0.01" defaultValue={customer.taxExempt ? 0 : org?.settings.defaultTaxRatePct ?? 0} placeholder="Tax %" />
                <SubmitButton className="w-full">Create invoice</SubmitButton>
              </ActionForm>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
