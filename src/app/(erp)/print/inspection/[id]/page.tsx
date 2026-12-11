import { uuidOr404 } from "@/lib/ids";
import { requireOrg } from "@/lib/tenancy";
import { InspectionDocument } from "@/components/documents/inspection";

export default async function PrintInspectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  return <InspectionDocument orgId={ctx.orgId} id={id} />;
}
