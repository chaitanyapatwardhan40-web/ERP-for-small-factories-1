import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { uuidOr404 } from "@/lib/ids";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { lotStory } from "@/modules/trace/service";
import { Card, DL, PageHeader, StatusBadge } from "@/components/ui/page";
import { CertUpload } from "@/components/trace/cert-upload";
import { deleteAttachmentAction } from "@/modules/documents/actions";
import { fmtDate } from "@/lib/money";
import { qtyWords } from "@/lib/units";

export default async function LotPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const s = await lotStory(db, ctx.orgId, id);
  if (!s) notFound();
  const held = s.onHand.reduce((n, h) => n + h.qty, 0);
  // Five bars are said as five bars, with the inches they hold.
  const inWords = (n: number) => (s.buy && Number.isInteger(n / s.buy.factor) && n > 0 ? `${qtyWords(n / s.buy.factor, s.buy.uom)} (${qtyWords(n, s.uom)})` : qtyWords(n, s.uom));
  const certs = s.certs.filter((c) => c.kind === "cert" && c.current);
  return (
    <>
      <PageHeader
        title={`${s.madeOn ? "Lot" : "Heat / lot"} ${s.lot.lotNumber}`}
        description={`${s.sku} · ${s.name}`}
        crumbs={[{ href: "/lots", label: "Lots and certs" }]}
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Jobs it went into" padded={false}>
            {s.jobs.length ? (
              <table className="data" data-lot-jobs>
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Made</th>
                    <th className="num">Used</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {s.jobs.map((j) => (
                    <tr key={j.woId}>
                      <td>
                        <Link href={`/work-orders/${j.woId}`} className="font-medium text-brand hover:underline">
                          {j.number}
                        </Link>
                      </td>
                      <td>
                        {j.sku} <span className="text-ink-3">{j.name}</span>
                      </td>
                      <td className="num">{qtyWords(j.qty, s.uom)}</td>
                      <td>
                        <StatusBadge status={j.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">Not issued to a job yet.</p>
            )}
          </Card>
          <Card title="Shipments it left on" padded={false}>
            {s.shipments.length ? (
              <table className="data" data-lot-shipments>
                <thead>
                  <tr>
                    <th>Shipment</th>
                    <th>Customer</th>
                    <th>Shipped</th>
                    <th>Part</th>
                    <th>Through</th>
                  </tr>
                </thead>
                <tbody>
                  {s.shipments.map((x) => (
                    <tr key={`${x.id}-${x.sku}`}>
                      <td>
                        <Link href={`/shipments/${x.id}`} className="font-medium text-brand hover:underline">
                          {x.number}
                        </Link>
                      </td>
                      <td>{x.customer}</td>
                      <td>{fmtDate(x.shippedAt)}</td>
                      <td>{x.sku}</td>
                      <td className="text-ink-3">{x.via ?? "as it is"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">Nothing made from it has shipped yet.</p>
            )}
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Where it came from">
            <DL
              rows={[
                ["Part", <Link key="p" href={`/items/${s.lot.itemId}`} className="text-brand hover:underline">{s.sku}</Link>],
                [
                  "From",
                  s.vendor && s.lot.vendorId ? (
                    <Link key="v" href={`/vendors/${s.lot.vendorId}`} className="text-brand hover:underline">
                      {s.vendor}
                    </Link>
                  ) : s.customer ? (
                    <span key="c">
                      <Link href={`/customers/${s.customer.id}`} className="text-brand hover:underline">
                        {s.customer.name}
                      </Link>{" "}
                      <span className="text-ink-3">(their own part, off the books)</span>
                    </span>
                  ) : s.madeOn ? (
                    "made here"
                  ) : (
                    "counted in"
                  ),
                ],
                ...(s.receipt ? ([["Receipt", <span key="r">{s.receipt.number} on <Link href={`/purchasing/${s.receipt.poId}`} className="text-brand hover:underline">{s.receipt.poNumber}</Link></span>]] as [string, React.ReactNode][]) : []),
                ...(s.madeOn ? ([["Made on", <Link key="w" href={`/work-orders/${s.madeOn.id}`} className="text-brand hover:underline">{s.madeOn.number}</Link>]] as [string, React.ReactNode][]) : []),
                ["In", fmtDate(s.lot.receivedAt)],
                ["Quantity in", inWords(Number(s.lot.qtyReceived))],
                ["On the shelf", held > 0 ? `${qtyWords(held, s.uom)} (${s.onHand.map((h) => `${h.location} ${qtyWords(h.qty, s.uom)}`).join(", ")})` : "none"],
                ...s.other.map((o) => [o.type === "scrap" ? "Scrapped" : o.type === "adjust" ? "Count adjustments" : o.type === "return" ? "Returned" : o.type, qtyWords(Math.abs(o.qty), s.uom)] as [string, React.ReactNode]),
              ]}
            />
          </Card>
          <Card title={s.madeOn ? "Certs and records" : "Mill cert"}>
            {certs.length ? (
              <ul className="mb-3 space-y-1.5 text-sm" data-lot-certs>
                {certs.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate">
                      <a href={`/api/files/${c.id}`} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline" data-cert>
                        {c.filename}
                      </a>{" "}
                      <span className="text-xs text-ink-3">{fmtDate(c.createdAt)}</span>
                    </span>
                    {can(ctx.role, "documents.edit") ? (
                      <form action={deleteAttachmentAction}>
                        <input type="hidden" name="id" value={c.id} />
                        <input type="hidden" name="returnTo" value={`/lots/${s.lot.id}`} />
                        <button className="text-xs text-ink-3 hover:text-bad" type="submit">
                          delete
                        </button>
                      </form>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mb-3 text-sm text-warn">{s.madeOn ? "Nothing on file." : "No cert on file. The certificate of conformance for anything made from this heat will say so."}</p>
            )}
            {can(ctx.role, "documents.edit") ? <CertUpload entityType="lot" entityId={s.lot.id} returnTo={`/lots/${s.lot.id}`} /> : null}
          </Card>
        </div>
      </div>
    </>
  );
}
