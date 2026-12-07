import { uuidOr404 } from "@/lib/ids";
import { requireOrg } from "@/lib/tenancy";
import { InvoiceDocument } from "@/components/documents/invoice";

export default async function PrintInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  return <InvoiceDocument orgId={ctx.orgId} id={id} />;
}
