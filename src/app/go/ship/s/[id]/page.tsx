import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { customers, items, locations, salesOrders, shipmentLines, shipments } from "@/lib/db/schema";
import { fmtQty } from "@/lib/money";
import { uuidOr404 } from "@/lib/ids";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { GoCard, GoPage, GoRow, bigInput } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goShipShipmentAction } from "@/modules/frontline/actions";

/** A shipment the office packed: check the lines, add tracking, tap Shipped. */
export default async function ShipShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const [row] = await db
    .select({ s: shipments, customer: customers.name, order: salesOrders.number })
    .from(shipments)
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .innerJoin(salesOrders, eq(salesOrders.id, shipments.orderId))
    .where(and(eq(shipments.id, id), eq(shipments.orgId, ctx.orgId)));
  if (!row) notFound();
  const lines = await db
    .select({ l: shipmentLines, sku: items.sku, name: items.name, uom: items.uom, loc: locations.code })
    .from(shipmentLines)
    .innerJoin(items, eq(items.id, shipmentLines.itemId))
    .leftJoin(locations, eq(locations.id, shipmentLines.locationId))
    .where(eq(shipmentLines.shipmentId, row.s.id));
  return (
    <GoPage title={row.s.number} back={{ href: "/go/ship", label: "Ship" }}>
      <GoCard>
        <div className="text-lg font-semibold">{row.customer}</div>
        <div className="text-base text-ink-2">
          {row.order}
          {row.s.carrier ? ` · ${row.s.carrier}` : ""} · {row.s.packages} package{row.s.packages === 1 ? "" : "s"}
        </div>
      </GoCard>
      <GoCard title="In the box">
        {lines.map((x) => (
          <GoRow key={x.l.id} title={`${x.sku} · ${fmtQty(x.l.qty)} ${x.uom}`} detail={`${x.name}${x.l.lotNumber ? ` · lot ${x.l.lotNumber}` : ""}${x.loc ? ` · from ${x.loc}` : ""}`} />
        ))}
      </GoCard>
      {row.s.status === "draft" ? (
        <ActionForm action={goShipShipmentAction} className="space-y-3" large>
          <input type="hidden" name="shipmentId" value={row.s.id} />
          <input name="tracking" className={bigInput} placeholder="Tracking number (optional)" defaultValue={row.s.tracking ?? ""} autoComplete="off" />
          <SubmitButton size="lg" className="w-full">
            Shipped
          </SubmitButton>
        </ActionForm>
      ) : (
        <GoCard>
          <p className="text-base text-ink-2">Shipped{row.s.shippedAt ? ` on ${row.s.shippedAt.toISOString().slice(0, 10)}` : ""}.</p>
        </GoCard>
      )}
    </GoPage>
  );
}
