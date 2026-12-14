import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { uuidOr404 } from "@/lib/ids";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { customers, items, orgs, salesOrderLines, salesOrders, workOrderMaterials, workOrders } from "@/lib/db/schema";
import { PrintDoc } from "@/components/print";
import { QrCode } from "@/components/qr";
import { fmtDate, fmtQty, round4, today } from "@/lib/money";
import { itemStock } from "@/modules/frontline/work";

export const metadata = { title: "Pick list" };

type Line = { key: string; sku: string; name: string; qty: number; uom: string; where: string[] };

/**
 * What to pull from the shelves for a job or an order, with where the book
 * says it is. Scanning the code opens the job (issue it all) or the order
 * (ship it) on a front-line phone.
 */
export default async function PrintPickListPage({ params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  uuidOr404(id);
  if (kind !== "wo" && kind !== "order") notFound();
  const ctx = await requireOrg();
  const db = await getDb();
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  const where = async (itemId: string) => (await itemStock(db, ctx.orgId, itemId)).filter((s) => s.qty > 0).map((s) => `${s.code}${s.lotNumber ? ` lot ${s.lotNumber}` : ""}: ${fmtQty(s.qty)}`);

  if (kind === "wo") {
    const [row] = await db
      .select({ wo: workOrders, sku: items.sku, name: items.name, uom: items.uom })
      .from(workOrders)
      .innerJoin(items, eq(items.id, workOrders.itemId))
      .where(and(eq(workOrders.id, id), eq(workOrders.orgId, ctx.orgId)));
    if (!row) notFound();
    const mats = await db
      .select({ m: workOrderMaterials, sku: items.sku, name: items.name, uom: items.uom, owner: customers.name })
      .from(workOrderMaterials)
      .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
      .leftJoin(customers, eq(customers.id, items.ownerCustomerId))
      .where(eq(workOrderMaterials.workOrderId, row.wo.id))
      .orderBy(asc(items.sku));
    const lines: Line[] = await Promise.all(
      mats
        .map((x) => ({ ...x, left: round4(Number(x.m.qtyRequired) - Number(x.m.qtyIssued)) }))
        .filter((x) => x.left > 0)
        .map(async (x) => ({ key: x.m.id, sku: x.sku, name: x.owner ? `${x.name} (supplied by ${x.owner})` : x.name, qty: x.left, uom: x.uom, where: await where(x.m.itemId) })),
    );
    return (
      <PrintDoc
        title="Pick list"
        number={row.wo.number}
        org={org}
        meta={[
          ["For", `${row.sku} × ${fmtQty(row.wo.qty)} ${row.uom}`],
          ["Due", fmtDate(row.wo.dueDate) || "—"],
          ["Printed", fmtDate(today())],
        ]}
        party={{ label: "Job", name: row.name }}
        qr={<QrCode kind="wo" code={row.wo.number} caption="Scan to issue" />}
      >
        <PickTable lines={lines} empty="Everything for this job is already issued." />
      </PrintDoc>
    );
  }

  const [row] = await db
    .select({ o: salesOrders, customer: customers.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.id, id), eq(salesOrders.orgId, ctx.orgId)));
  if (!row) notFound();
  const ol = await db
    .select({ l: salesOrderLines, sku: items.sku, name: items.name, uom: items.uom, type: items.type })
    .from(salesOrderLines)
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(eq(salesOrderLines.orderId, row.o.id))
    .orderBy(asc(salesOrderLines.lineNo));
  const lines: Line[] = await Promise.all(
    ol
      .map((x) => ({ ...x, left: round4(Number(x.l.qty) - Number(x.l.qtyShipped) - Number(x.l.qtyCancelled)) }))
      .filter((x) => x.left > 0 && x.type !== "service")
      .map(async (x) => ({ key: x.l.id, sku: x.sku, name: x.l.description || x.name, qty: x.left, uom: x.uom, where: await where(x.l.itemId) })),
  );
  return (
    <PrintDoc
      title="Pick list"
      number={row.o.number}
      org={org}
      meta={[
        ["Promised", fmtDate(row.o.promisedDate) || "—"],
        ["Ship via", row.o.shipVia || "—"],
        ["Printed", fmtDate(today())],
      ]}
      party={{ label: "Customer", name: row.customer }}
      qr={<QrCode kind="order" code={row.o.number} caption="Scan to ship" />}
    >
      <PickTable lines={lines} empty="Everything on this order has shipped." />
    </PrintDoc>
  );
}

function PickTable({ lines, empty }: { lines: Line[]; empty: string }) {
  return (
    <table className="data">
      <thead>
        <tr>
          <th>Part</th>
          <th>Description</th>
          <th className="num">Pick</th>
          <th>Where the book says it is</th>
          <th className="w-20">Picked</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.key} className="h-10 align-top">
            <td className="font-mono text-xs">{l.sku}</td>
            <td>{l.name}</td>
            <td className="num">
              {fmtQty(l.qty)} {l.uom}
            </td>
            <td className="text-xs">{l.where.length ? l.where.join(", ") : <span className="text-bad">none on the book</span>}</td>
            <td></td>
          </tr>
        ))}
        {!lines.length ? (
          <tr>
            <td colSpan={5} className="text-ink-3">
              {empty}
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
  );
}
