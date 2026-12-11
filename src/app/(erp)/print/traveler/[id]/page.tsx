import { notFound } from "next/navigation";
import { uuidOr404 } from "@/lib/ids";
import { and, asc, eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { attachments, items, orgs, salesOrderLines, salesOrders, vendors, workCenters, workOrderMaterials, workOrderOperations, workOrders } from "@/lib/db/schema";
import { jobTrace } from "@/modules/trace/service";
import { PrintDoc } from "@/components/print";
import { QrCode } from "@/components/qr";
import { fmtDate, fmtQty } from "@/lib/money";

/** The shop traveler: what to make, from what, in which steps, with sign-offs. */
export default async function PrintTravelerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [row] = await db.select({ wo: workOrders, item: items }).from(workOrders).innerJoin(items, eq(items.id, workOrders.itemId)).where(and(eq(workOrders.id, id), eq(workOrders.orgId, ctx.orgId)));
  if (!row) notFound();
  const { wo, item } = row;
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  const [ops, mats, drawings, so] = await Promise.all([
    db.select({ op: workOrderOperations, wc: workCenters.name, vendor: vendors.name }).from(workOrderOperations).leftJoin(workCenters, eq(workCenters.id, workOrderOperations.workCenterId)).leftJoin(vendors, eq(vendors.id, workOrderOperations.outsideVendorId)).where(eq(workOrderOperations.workOrderId, wo.id)).orderBy(asc(workOrderOperations.seq)),
    db.select({ m: workOrderMaterials, sku: items.sku, name: items.name, uom: items.uom }).from(workOrderMaterials).innerJoin(items, eq(items.id, workOrderMaterials.itemId)).where(eq(workOrderMaterials.workOrderId, wo.id)),
    db.select().from(attachments).where(and(eq(attachments.entityType, "item"), eq(attachments.entityId, item.id), eq(attachments.current, true))),
    wo.salesOrderLineId ? db.select({ o: salesOrders }).from(salesOrderLines).innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId)).where(eq(salesOrderLines.id, wo.salesOrderLineId)).then((r) => r[0]?.o) : Promise.resolve(undefined),
  ]);
  // The heats already issued to the job print on it; what is not issued yet is written in by hand.
  const used = (await jobTrace(db, ctx.orgId, wo.id))?.materials ?? [];
  return (
    <PrintDoc
      title="Traveler"
      number={wo.number}
      org={org}
      meta={[
        ["Part", `${item.sku} rev ${item.revision}`],
        ["Drawing", item.drawingNumber ?? drawings[0]?.filename ?? "—"],
        ["Quantity", `${fmtQty(wo.qty)} ${item.uom}`],
        ["Due", fmtDate(wo.dueDate) || "—"],
        ["Sales order", so ? `${so.number}${so.customerPo ? ` / PO ${so.customerPo}` : ""}` : "stock"],
        ["Priority", String(wo.priority)],
      ]}
      party={{ label: "Make", name: item.name, lines: item.description ? [item.description] : [] }}
      notes={wo.notes}
      qr={<QrCode kind="wo" code={wo.number} caption="Scan: the job" />}
    >
      <h3 className="mb-1 mt-2 text-xs font-semibold uppercase text-ink-3">Materials</h3>
      <table className="data mb-6">
        <thead>
          <tr>
            <th>Part</th>
            <th>Description</th>
            <th className="num">Qty required</th>
            <th>Used at</th>
            <th>Lot used</th>
            <th>Issued by</th>
          </tr>
        </thead>
        <tbody>
          {mats.map(({ m, sku, name, uom }) => (
            <tr key={m.id}>
              <td className="font-mono text-xs">{sku}</td>
              <td>{name}</td>
              <td className="num whitespace-nowrap">
                {fmtQty(m.qtyRequired)} {uom}
              </td>
              <td>{ops.length > 1 ? `Step ${m.opSeq ?? ops[ops.length - 1].op.seq}` : ""}</td>
              <td className="w-32 font-mono text-xs">{used.filter((t) => t.itemId === m.itemId && t.lot).map((t) => t.lot).join(", ")}</td>
              <td className="w-28"></td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 className="mb-1 text-xs font-semibold uppercase text-ink-3">Operations</h3>
      <table className="data">
        <thead>
          <tr>
            <th>Seq</th>
            <th className="w-14">Scan</th>
            <th>Operation and instructions</th>
            <th>Work center</th>
            <th className="num">Plan h</th>
            <th>Operator</th>
            <th className="num">Good</th>
            <th className="num">Scrap</th>
            <th>Date / sign</th>
          </tr>
        </thead>
        <tbody>
          {ops.map(({ op, wc, vendor }) => (
            <tr key={op.id} className="h-12 align-top">
              <td>{op.seq}</td>
              <td className="py-1">
                <QrCode kind="op" code={`${wo.number}.${op.seq}`} size={44} />
              </td>
              <td>
                <div className="font-medium">{op.name}</div>
                {op.instructions ? <div className="text-xs">{op.instructions}</div> : null}
              </td>
              <td>
                {op.outsideVendorId ? (vendor ?? "Outside") : (wc ?? "")}
                {op.backflush ? <div className="text-[10px] text-ink-3">Parts used at this step</div> : null}
              </td>
              <td className="num">{fmtQty(Number(op.plannedSetupHours) + Number(op.plannedRunHours))}</td>
              <td className="w-24"></td>
              <td className="w-14"></td>
              <td className="w-14"></td>
              <td className="w-28"></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-6 grid grid-cols-3 gap-6 text-xs">
        <div className="border-t border-ink pt-1">Final inspection</div>
        <div className="border-t border-ink pt-1">Packed by</div>
        <div className="border-t border-ink pt-1">Date</div>
      </div>
    </PrintDoc>
  );
}
