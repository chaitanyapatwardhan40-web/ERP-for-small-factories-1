import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { fenced } from "@/lib/db/fence";
import { InspectionDocument } from "@/components/documents/inspection";
import { parsePaperworkToken } from "@/modules/messages/service";
import { shipmentPaperwork } from "@/modules/trace/service";

export const metadata = { title: "Inspection report" };

/** An inspection report opened from a shipment's paperwork link: only the inspections of the jobs behind that shipment. */
export default async function PublicInspectionPage({ params }: { params: Promise<{ token: string; id: string }> }) {
  const { token, id } = await params;
  const paper = parsePaperworkToken(token);
  if (!paper || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const records = await fenced(await getDb(), paper.orgId, (tx) => shipmentPaperwork(tx, paper.orgId, paper.shipmentId, { people: false }));
  if (!records?.inspections.some((i) => i.id === id)) notFound();
  return <InspectionDocument orgId={paper.orgId} id={id} />;
}
