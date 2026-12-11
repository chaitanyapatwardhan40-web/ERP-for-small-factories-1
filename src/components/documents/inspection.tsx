import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { customers, inspectionPlans, inspections, items, orgs, salesOrderLines, salesOrders, users, workOrders } from "@/lib/db/schema";
import { PrintDoc } from "@/components/print";
import { fmtDate, fmtQty } from "@/lib/money";

/**
 * An inspection as a report: what was checked, against what, what was read
 * and who signed for it. Printed for the job's file, and opened by the
 * customer from the paperwork that goes with a shipment.
 */
export async function InspectionDocument({ orgId, id }: { orgId: string; id: string }) {
  const db = await getDb();
  const [row] = await db
    .select({ i: inspections, plan: inspectionPlans, by: users.name, sku: items.sku, name: items.name, rev: items.revision, drawing: items.drawingNumber })
    .from(inspections)
    .leftJoin(inspectionPlans, eq(inspectionPlans.id, inspections.planId))
    .leftJoin(users, eq(users.id, inspections.inspectedBy))
    .leftJoin(items, eq(items.id, inspections.itemId))
    .where(and(eq(inspections.id, id), eq(inspections.orgId, orgId)));
  if (!row) notFound();
  const { i, plan } = row;
  const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
  const [job] =
    i.refType === "wo" && i.refId
      ? await db
          .select({ wo: workOrders, order: salesOrders.number, customerPo: salesOrders.customerPo, customer: customers.name })
          .from(workOrders)
          .leftJoin(salesOrderLines, eq(salesOrderLines.id, workOrders.salesOrderLineId))
          .leftJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
          .leftJoin(customers, eq(customers.id, salesOrders.customerId))
          .where(and(eq(workOrders.id, i.refId), eq(workOrders.orgId, orgId)))
      : [];
  const title = plan?.name ?? (i.stage === "final" ? "Final inspection" : i.stage === "incoming" ? "Incoming inspection" : "In-process inspection");
  const spec = (name: string) => {
    const c = plan?.checklist.find((x) => x.name === name);
    if (!c) return "";
    if (c.type !== "measurement") return c.type === "document" ? "On file" : "Visual";
    return c.min != null || c.max != null ? `${c.min ?? ""} to ${c.max ?? ""} ${c.unit ?? ""}`.trim() : "Per drawing";
  };
  return (
    <PrintDoc
      title="Inspection report"
      number={job?.wo.number ?? fmtDate(i.inspectedAt)}
      org={org}
      meta={[
        ["Inspection", title],
        ["Date", fmtDate(i.inspectedAt)],
        ["Inspected", fmtQty(i.qtyInspected)],
        ["Rejected", fmtQty(i.qtyRejected)],
        ["Result", i.result === "pass" ? "Accepted" : "Rejected"],
      ]}
      party={{
        label: "Part",
        name: row.sku ? `${row.sku}${row.rev ? ` rev ${row.rev}` : ""}` : "—",
        lines: [row.name, row.drawing ? `Drawing ${row.drawing}` : undefined, job ? `Job ${job.wo.number}, ${fmtQty(job.wo.qty)} made` : i.refType && i.refType !== "wo" ? `Reference ${i.refType}` : undefined].filter(Boolean) as string[],
      }}
      secondParty={job?.customer ? { label: "Customer", name: job.customer, lines: [job.order ? `Order ${job.order}` : undefined, job.customerPo ? `PO ${job.customerPo}` : undefined].filter(Boolean) as string[] } : undefined}
      notes={i.notes}
      footer={
        <div className="mt-8 grid grid-cols-2 gap-8">
          <div>
            <div className="border-t border-ink pt-1">Inspected by{row.by ? `: ${row.by}` : ""}</div>
          </div>
          <div>
            <div className="border-t border-ink pt-1">Date: {fmtDate(i.inspectedAt)}</div>
          </div>
        </div>
      }
    >
      <table className="data" data-inspection-results>
        <thead>
          <tr>
            <th>#</th>
            <th>Characteristic</th>
            <th>Requirement</th>
            <th>Result</th>
            <th>Accept</th>
          </tr>
        </thead>
        <tbody>
          {i.measurements.map((m, n) => (
            <tr key={n}>
              <td className="text-ink-3">{n + 1}</td>
              <td>{m.name}</td>
              <td className="text-ink-2">{spec(m.name)}</td>
              <td>{m.value === undefined || m.value === "" ? (m.pass ? "OK" : "—") : String(m.value)}</td>
              <td className={m.pass ? "" : "font-semibold"}>{m.pass ? "Yes" : "No"}</td>
            </tr>
          ))}
          {!i.measurements.length ? (
            <tr>
              <td colSpan={5} className="text-ink-3">
                No checks were listed on this inspection.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </PrintDoc>
  );
}
