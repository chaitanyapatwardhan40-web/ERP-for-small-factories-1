import { notFound } from "next/navigation";
import { uuidOr404 } from "@/lib/ids";
import { and, asc, eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { items, orgs, purchaseOrderLines, purchaseOrders, vendors, workOrderOperations, workOrders } from "@/lib/db/schema";
import { PrintDoc } from "@/components/print";
import { QrCode } from "@/components/qr";
import { formatAddress } from "@/lib/forms";
import { jobTrace } from "@/modules/trace/service";
import { fmtDate, fmtQty } from "@/lib/money";

/** The slip that goes in the box with parts sent to an outside vendor: what they are, what to do to them, and what to send back with them. */
export default async function PrintOutsideSlipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [row] = await db.select({ po: purchaseOrders, vendor: vendors }).from(purchaseOrders).innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId)).where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.orgId, ctx.orgId)));
  if (!row || !row.po.workOrderId) notFound();
  const { po, vendor } = row;
  const woId = row.po.workOrderId;
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  const [job] = await db.select({ wo: workOrders, sku: items.sku, name: items.name, rev: items.revision, drawing: items.drawingNumber }).from(workOrders).innerJoin(items, eq(items.id, workOrders.itemId)).where(eq(workOrders.id, woId));
  const lines = await db
    .select({ l: purchaseOrderLines, step: workOrderOperations.name, instructions: workOrderOperations.instructions })
    .from(purchaseOrderLines)
    .leftJoin(workOrderOperations, eq(workOrderOperations.id, purchaseOrderLines.workOrderOperationId))
    .where(and(eq(purchaseOrderLines.poId, po.id), eq(purchaseOrderLines.lineType, "item")))
    .orderBy(asc(purchaseOrderLines.lineNo));
  const trace = await jobTrace(db, ctx.orgId, woId);
  // The heats the parts are made of, so the vendor's cert can name them.
  const heats = (trace?.materials ?? []).filter((m) => m.lot && !m.madeOn);
  return (
    <PrintDoc
      title="Packing slip"
      number={po.number}
      org={org}
      meta={[
        ["Sent", fmtDate(po.orderDate)],
        ["Due back", fmtDate(po.expectedDate) || "—"],
        ["Our job", job?.wo.number ?? "—"],
        ["Ship via", po.shipVia || "—"],
      ]}
      party={{ label: "To", name: vendor.name, lines: [...formatAddress(vendor.address), vendor.phone ?? undefined].filter(Boolean) as string[] }}
      secondParty={{ label: "Return to", name: org?.settings.company?.legalName || org?.name, lines: formatAddress(po.shipTo ?? org?.settings.company?.address) }}
      notes={po.notes}
      footer={
        <>
          <p className="mb-6">Count the parts on receipt. Return them with your certificate of conformance and quote {po.number} on your packing slip and invoice.</p>
          <div className="grid grid-cols-2 gap-8">
            <div>
              <div className="border-t border-ink pt-1">Received by</div>
            </div>
            <div>
              <div className="border-t border-ink pt-1">Date</div>
            </div>
          </div>
        </>
      }
      qr={<QrCode kind="po" code={po.number} caption="Scan to receive back" />}
    >
      <table className="data">
        <thead>
          <tr>
            <th className="num">Qty</th>
            <th>Part</th>
            <th>Rev</th>
            <th>Description</th>
            <th>Process</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(({ l, step, instructions }) => (
            <tr key={l.id}>
              <td className="num font-semibold">{fmtQty(l.qty)}</td>
              <td className="font-mono text-xs">{job?.sku}</td>
              <td>{job?.rev ?? "—"}</td>
              <td>
                {job?.name}
                {job?.drawing ? <div className="text-xs text-ink-3">Drawing {job.drawing}</div> : null}
              </td>
              <td>
                <div className="font-medium">{step ?? l.description}</div>
                {instructions ? <div className="text-xs text-ink-3">{instructions}</div> : null}
                {l.notes ? <div className="text-xs text-ink-3">{l.notes}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {heats.length ? (
        <p className="mt-4 text-xs" data-slip-heats>
          <span className="font-semibold uppercase text-ink-3">Material </span>
          {heats.map((m) => `${m.name}, heat ${m.lot}`).join("; ")}
        </p>
      ) : null}
    </PrintDoc>
  );
}
