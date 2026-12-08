import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { requireOrg } from "@/lib/tenancy";
import { isUuid } from "@/lib/ids";
import { shipmentLabels, shipments } from "@/lib/db/schema";
import { labelSetup } from "@/modules/labels/service";
import { sampleLabelSvg } from "@/modules/labels/sample";

export const dynamic = "force-dynamic";

/** The label to print: EasyPost's own file, or a sample company's label drawn here. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return new Response("Not found", { status: 404 });
  const ctx = await requireOrg();
  const db = await getDb();
  const [row] = await db
    .select({ l: shipmentLabels, number: shipments.number })
    .from(shipmentLabels)
    .innerJoin(shipments, eq(shipments.id, shipmentLabels.shipmentId))
    .where(and(eq(shipmentLabels.id, id), eq(shipmentLabels.orgId, ctx.orgId)));
  if (!row) return new Response("Not found", { status: 404 });
  if (row.l.labelUrl) redirect(row.l.labelUrl);
  const setup = await labelSetup(db, ctx.orgId, row.l.shipmentId);
  const lines = (a: typeof setup.from) => [a.company, a.name, a.street1, a.street2, `${a.city}, ${a.state} ${a.zip}`.trim(), a.country === "US" ? undefined : a.country].filter((x): x is string => !!x && x.trim() !== ",");
  const svg = sampleLabelSvg({ from: lines(setup.from), to: lines(setup.to), carrier: row.l.carrier, service: row.l.service, tracking: row.l.trackingCode, reference: row.number, weightOz: Number(row.l.weightOz) });
  return new Response(svg, { headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "private, no-store" } });
}
