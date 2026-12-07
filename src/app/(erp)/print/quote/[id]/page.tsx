import { uuidOr404 } from "@/lib/ids";
import { requireOrg } from "@/lib/tenancy";
import { QuoteDocument } from "@/components/documents/quote";

export default async function PrintQuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  return <QuoteDocument orgId={ctx.orgId} id={id} />;
}
