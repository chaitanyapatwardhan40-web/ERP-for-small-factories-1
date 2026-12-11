import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { items, purchaseOrderLines, purchaseOrders, vendors } from "@/lib/db/schema";
import { round4 } from "@/lib/money";
import { qtyWords } from "@/lib/units";
import { uuidOr404 } from "@/lib/ids";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Stepper } from "@/components/go/controls";
import { GoCard, GoPage, Label, bigInput, bigSelect } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goReceiveAction } from "@/modules/frontline/actions";
import { homeLocation, stockLocations } from "@/modules/frontline/work";

/** A delivery arriving: every line is set to what is due, so a full delivery is one tap. */
export default async function ReceivePoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const [row] = await db
    .select({ po: purchaseOrders, vendor: vendors.name })
    .from(purchaseOrders)
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.orgId, ctx.orgId)));
  if (!row) notFound();
  const lines = (
    await db
      .select({ l: purchaseOrderLines, sku: items.sku, name: items.name, uom: items.uom, trackLots: items.trackLots })
      .from(purchaseOrderLines)
      .leftJoin(items, eq(items.id, purchaseOrderLines.itemId))
      .where(eq(purchaseOrderLines.poId, row.po.id))
      .orderBy(asc(purchaseOrderLines.lineNo))
  )
    .filter((x) => x.l.lineType === "item")
    .map((x) => ({ ...x, due: Math.max(0, round4(Number(x.l.qty) - Number(x.l.qtyReceived) - Number(x.l.qtyCancelled))) }))
    .filter((x) => x.due > 0);
  const [locs, home] = await Promise.all([stockLocations(db, ctx.orgId), homeLocation(db, ctx.orgId, ctx.device.locationId)]);
  const receivable = ["sent", "confirmed", "partially_received"].includes(row.po.status);
  return (
    <GoPage title={row.po.number} back={{ href: "/go/receive", label: "Receive" }}>
      <GoCard>
        <div className="text-lg font-semibold">{row.vendor}</div>
        <div className="text-base text-ink-2">
          {row.po.status.replaceAll("_", " ")}
          {row.po.workOrderId ? " · parts back from outside work" : ""}
        </div>
      </GoCard>
      {receivable && lines.length ? (
        <ActionForm action={goReceiveAction} className="space-y-3" large>
          <input type="hidden" name="poId" value={row.po.id} />
          {lines.map((x, i) => (
            <GoCard key={x.l.id} title={`${x.sku ?? x.l.description}`}>
              <input type="hidden" name={`lines[${i}][poLineId]`} value={x.l.id} />
              <input type="hidden" name={`lines[${i}][row]`} value={i} />
              <p className="mb-2 text-sm text-ink-3" data-due>
                {x.name} · {qtyWords(x.due, x.l.uom ?? x.uom)} due
                {Number(x.l.stockFactor) !== 1 && x.uom ? ` (${qtyWords(x.due * Number(x.l.stockFactor), x.uom)})` : ""}
              </p>
              <Stepper name={`lines[${i}][qty]`} label={`${x.sku} received`} defaultValue={x.due} />
              {x.trackLots && !row.po.workOrderId ? <input name={`lines[${i}][lotNumber]`} className={`${bigInput} mt-2`} placeholder="Heat or lot number on the tag" /> : null}
              {x.trackLots || row.po.workOrderId ? (
                <label className="mt-2 block text-sm text-ink-2">
                  {row.po.workOrderId ? "Photo of the vendor's cert" : "Photo of the mill cert"} (optional)
                  <input type="file" name={`lines[${i}][cert]`} accept="image/*,application/pdf" capture="environment" className="mt-1 block w-full text-sm" />
                </label>
              ) : null}
            </GoCard>
          ))}
          <div>
            <Label>Put it in</Label>
            <select name="locationId" defaultValue={home ?? ""} className={bigSelect}>
              {locs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.code} · {l.name}
                </option>
              ))}
            </select>
          </div>
          <input name="packingSlip" className={bigInput} placeholder="Packing slip number (optional)" />
          <SubmitButton size="lg" className="w-full">
            Received
          </SubmitButton>
        </ActionForm>
      ) : (
        <GoCard>
          <p className="text-base text-ink-2">
            {lines.length ? `This purchase order is ${row.po.status.replaceAll("_", " ")}; the office sends it before it can be received.` : "Everything on it has arrived."}
          </p>
        </GoCard>
      )}
    </GoPage>
  );
}
