import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { customers, items, salesOrderLines, salesOrders } from "@/lib/db/schema";
import { fmtQty, round4 } from "@/lib/money";
import { uuidOr404 } from "@/lib/ids";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Stepper } from "@/components/go/controls";
import { GoCard, GoPage, Label, bigInput, bigSelect } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goShipOrderAction } from "@/modules/frontline/actions";
import { onHand } from "@/modules/inventory/service";
import { homeLocation, itemStock, stockLocations } from "@/modules/frontline/work";

/** Ship an order from the floor: each line set to what is left, up to what is on the shelf. */
export default async function ShipOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const [row] = await db
    .select({ o: salesOrders, customer: customers.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.id, id), eq(salesOrders.orgId, ctx.orgId)));
  if (!row) notFound();
  const all = await db
    .select({ l: salesOrderLines, sku: items.sku, name: items.name, uom: items.uom, type: items.type, trackLots: items.trackLots })
    .from(salesOrderLines)
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(eq(salesOrderLines.orderId, row.o.id))
    .orderBy(asc(salesOrderLines.lineNo));
  const open = all.map((x) => ({ ...x, open: Math.max(0, round4(Number(x.l.qty) - Number(x.l.qtyShipped) - Number(x.l.qtyCancelled))) })).filter((x) => x.open > 0);
  const [locs, home] = await Promise.all([stockLocations(db, ctx.orgId), homeLocation(db, ctx.orgId, ctx.device.locationId)]);
  const lines = await Promise.all(
    open.map(async (x) => {
      const stock = x.type === "service" ? x.open : await onHand(db, ctx.orgId, x.l.itemId);
      const lots = x.trackLots ? [...new Set((await itemStock(db, ctx.orgId, x.l.itemId)).filter((s) => s.lotNumber && s.qty > 0).map((s) => s.lotNumber as string))] : [];
      return { ...x, stock, lots };
    }),
  );
  const shippable = ["confirmed", "in_production", "partially_shipped"].includes(row.o.status) && !row.o.holdReason;
  return (
    <GoPage title={row.o.number} back={{ href: "/go/ship", label: "Ship" }}>
      <GoCard>
        <div className="text-lg font-semibold">{row.customer}</div>
        <div className="text-base text-ink-2">
          {row.o.status.replaceAll("_", " ")}
          {row.o.promisedDate ? ` · promised ${row.o.promisedDate}` : ""}
        </div>
        {row.o.holdReason ? <p className="mt-2 text-base text-bad">On hold: {row.o.holdReason}</p> : null}
      </GoCard>
      {shippable && lines.length ? (
        <ActionForm action={goShipOrderAction} className="space-y-3" large>
          <input type="hidden" name="orderId" value={row.o.id} />
          {lines.map((x, i) => (
            <GoCard key={x.l.id} title={x.sku}>
              <input type="hidden" name={`lines[${i}][orderLineId]`} value={x.l.id} />
              <p className="mb-2 text-sm text-ink-3">
                {x.l.description} · {fmtQty(x.open)} {x.uom} to ship{x.type === "service" ? "" : ` · ${fmtQty(x.stock)} in stock`}
              </p>
              <Stepper name={`lines[${i}][qty]`} label={`${x.sku} to ship`} defaultValue={Math.min(x.open, Math.max(0, x.stock))} />
              {x.trackLots ? (
                x.lots.length ? (
                  <select name={`lines[${i}][lotNumber]`} className={`${bigSelect} mt-2`} defaultValue={x.lots[0]}>
                    {x.lots.map((l) => (
                      <option key={l} value={l}>
                        Lot {l}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input name={`lines[${i}][lotNumber]`} className={`${bigInput} mt-2`} placeholder="Lot number" />
                )
              ) : null}
            </GoCard>
          ))}
          <div>
            <Label>From</Label>
            <select name="locationId" defaultValue={home ?? ""} className={bigSelect}>
              {locs
                .filter((l) => l.type !== "wip")
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
            </select>
          </div>
          <input name="carrier" className={bigInput} placeholder="Carrier" defaultValue={row.o.shipVia ?? ""} />
          <input name="tracking" className={bigInput} placeholder="Tracking number (optional)" autoComplete="off" />
          <SubmitButton size="lg" className="w-full">
            Ship
          </SubmitButton>
        </ActionForm>
      ) : (
        <GoCard>
          <p className="text-base text-ink-2">
            {lines.length ? `This order is ${row.o.holdReason ? "on hold" : row.o.status.replaceAll("_", " ")}; the office releases it first.` : "Everything on it has shipped."}
          </p>
        </GoCard>
      )}
    </GoPage>
  );
}
