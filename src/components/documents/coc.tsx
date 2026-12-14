import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { PrintDoc } from "@/components/print";
import { formatAddress, usableAddress } from "@/lib/forms";
import { shipmentHead, shipmentPaperwork, type JobTrace } from "@/modules/trace/service";
import { fmtDate, fmtQty } from "@/lib/money";
import { qtyWords } from "@/lib/units";
import { serialWords } from "@/modules/contract/serials";

/** Every job under a job: the ones that made the lots it used, too. */
const under = (j: JobTrace): JobTrace[] => [j, ...j.materials.flatMap((m) => (m.madeOn ? under(m.madeOn) : []))];

/**
 * Certificate of conformance for a shipment, with the records it rests on:
 * the heats of material in the parts and their mill certs, the outside
 * processes and the vendors' certs, and the inspections. With `links`, each
 * record opens from the certificate; that is how the copy a customer opens
 * from an email reaches the files without signing in.
 */
export async function CocDocument({ orgId, id, links }: { orgId: string; id: string; links?: { file: (attachmentId: string) => string; inspection: (inspectionId: string) => string } }) {
  const db = await getDb();
  const row = await shipmentHead(db, orgId, id);
  if (!row) notFound();
  const [[org], paper] = await Promise.all([db.select().from(orgs).where(eq(orgs.id, orgId)), shipmentPaperwork(db, orgId, id)]);
  const lines = paper?.lines ?? [];
  const jobs = [...new Map(lines.flatMap((l) => l.jobs.flatMap(under)).map((j) => [j.woId, j])).values()];
  const material = jobs.flatMap((j) => j.materials.filter((m) => !m.madeOn).map((m) => ({ ...m, job: j.number })));
  const outside = jobs.flatMap((j) => j.outside.filter((o) => o.back > 0).map((o) => ({ ...o, job: j.number })));
  const inspections = jobs.flatMap((j) => j.inspections.map((i) => ({ ...i, job: j.number })));
  const a = usableAddress(row.s.shipTo) ?? usableAddress(row.customer.shippingAddress) ?? usableAddress(row.customer.billingAddress);
  const file = (f: { id: string; filename: string }) =>
    links ? (
      <a key={f.id} href={links.file(f.id)} className="mr-2 text-brand underline" data-cert>
        {f.filename}
      </a>
    ) : (
      <span key={f.id} className="mr-2">
        {f.filename}
      </span>
    );
  return (
    <PrintDoc
      title="Certificate of conformance"
      number={row.s.number}
      org={org}
      meta={[
        ["Date", row.s.shippedAt ? fmtDate(row.s.shippedAt) : fmtDate(new Date())],
        ["Order", row.order.number],
        ["Your PO", row.order.customerPo ?? "—"],
      ]}
      party={{ label: "Customer", name: row.customer.name, lines: formatAddress(a) }}
      footer={
        <div className="mt-8 grid grid-cols-2 gap-8">
          <div>
            <div className="border-t border-ink pt-1">Authorized signature</div>
          </div>
          <div>
            <div className="border-t border-ink pt-1">Date</div>
          </div>
        </div>
      }
    >
      <p className="mb-4">
        {org?.settings.company?.legalName || org?.name} certifies that the items listed below were manufactured, inspected and tested in accordance with the purchase order requirements, applicable drawings and specifications, and conform to them. Records of
        material, process and inspection are on file and available on request.
      </p>
      <table className="data">
        <thead>
          <tr>
            <th>Part</th>
            <th>Description</th>
            <th>Rev</th>
            <th>Drawing</th>
            <th className="num">Qty</th>
            <th>Lot / serial</th>
            <th>Work order</th>
            <th>Final inspection</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const finals = l.jobs.flatMap((j) => j.inspections.filter((i) => i.stage === "final"));
            const last = finals[finals.length - 1];
            return (
              <tr key={l.lineId}>
                <td className="whitespace-nowrap font-mono text-xs">
                  {l.sku}
                  {l.customerPart ? <div className="font-sans text-ink-3">your no. {l.customerPart}</div> : null}
                </td>
                <td>{l.name}</td>
                <td>{l.revision}</td>
                <td>{l.drawing ?? "—"}</td>
                <td className="num">{fmtQty(l.qty)}</td>
                <td>{l.lots.join(", ") || "—"}</td>
                <td className="font-mono text-xs">{l.jobs.map((j) => `${j.number}${j.bomRev ? ` (BOM rev ${j.bomRev})` : ""}`).join(", ") || "stock"}</td>
                <td>{last ? `${last.result} · ${fmtDate(last.at)}` : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {lines.some((l) => l.serials.length) ? (
        <>
          <h3 className="mb-1 mt-6 text-xs font-semibold uppercase text-ink-3">Serial numbers</h3>
          <table className="data" data-coc-serials>
            <thead>
              <tr>
                <th>Part</th>
                <th className="num">Units</th>
                <th>Serial numbers</th>
              </tr>
            </thead>
            <tbody>
              {lines
                .filter((l) => l.serials.length)
                .map((l) => (
                  <tr key={l.lineId}>
                    <td className="whitespace-nowrap font-mono text-xs">{l.sku}</td>
                    <td className="num">{l.serials.length}</td>
                    <td>{serialWords(l.serials)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </>
      ) : null}
      {material.length ? (
        <>
          <h3 className="mb-1 mt-6 text-xs font-semibold uppercase text-ink-3">Material</h3>
          <table className="data" data-coc-material>
            <thead>
              <tr>
                <th>Material</th>
                <th>Heat / lot</th>
                <th>From</th>
                <th className="num">Used</th>
                <th>Work order</th>
                <th>Mill cert</th>
              </tr>
            </thead>
            <tbody>
              {material.map((m) => (
                <tr key={`${m.job}-${m.itemId}-${m.lot}`}>
                  <td>
                    {m.name}
                    <div className="font-mono text-xs text-ink-3">{m.sku}</div>
                  </td>
                  <td className="whitespace-nowrap font-mono text-xs">{m.lot ?? "not recorded"}</td>
                  <td>{m.suppliedBy ? "supplied by customer" : (m.vendor ?? "—")}</td>
                  <td className="num whitespace-nowrap">{qtyWords(m.qty, m.uom)}</td>
                  <td className="whitespace-nowrap font-mono text-xs">{m.job}</td>
                  <td className="whitespace-nowrap">{m.certs.length ? m.certs.map(file) : m.lot && !m.suppliedBy ? "not on file" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      {outside.length ? (
        <>
          <h3 className="mb-1 mt-6 text-xs font-semibold uppercase text-ink-3">Outside processing</h3>
          <table className="data" data-coc-outside>
            <thead>
              <tr>
                <th>Process</th>
                <th>Vendor</th>
                <th className="num">Qty</th>
                <th>Returned</th>
                <th>Work order</th>
                <th>Vendor&apos;s cert</th>
              </tr>
            </thead>
            <tbody>
              {outside.map((o) => (
                <tr key={`${o.poId}-${o.description}`}>
                  <td>{o.step ?? o.description}</td>
                  <td>{o.vendor}</td>
                  <td className="num">{fmtQty(o.back)}</td>
                  <td>{o.backOn ? fmtDate(o.backOn) : "—"}</td>
                  <td className="whitespace-nowrap font-mono text-xs">{o.job}</td>
                  <td className="whitespace-nowrap">{o.certs.length ? o.certs.map(file) : "not on file"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      {inspections.length ? (
        <>
          <h3 className="mb-1 mt-6 text-xs font-semibold uppercase text-ink-3">Inspection</h3>
          <table className="data" data-coc-inspections>
            <thead>
              <tr>
                <th>Inspection</th>
                <th>Date</th>
                <th>By</th>
                <th className="num">Checked</th>
                <th className="num">Rejected</th>
                <th>Work order</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {inspections.map((i) => (
                <tr key={i.id}>
                  <td>
                    {links ? (
                      <a href={links.inspection(i.id)} className="text-brand underline" data-inspection-report>
                        {i.plan}
                      </a>
                    ) : (
                      i.plan
                    )}
                  </td>
                  <td>{fmtDate(i.at)}</td>
                  <td>{i.by ?? "—"}</td>
                  <td className="num">{fmtQty(i.qtyInspected)}</td>
                  <td className="num">{fmtQty(i.qtyRejected)}</td>
                  <td className="font-mono text-xs">{i.job}</td>
                  <td>{i.result === "pass" ? "Accepted" : "Rejected"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </PrintDoc>
  );
}
