import { uuidOr404 } from "@/lib/ids";
import { requireOrg } from "@/lib/tenancy";
import { OrderDocument } from "@/components/documents/order";

export default async function PrintOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  return <OrderDocument orgId={ctx.orgId} id={id} />;
}
