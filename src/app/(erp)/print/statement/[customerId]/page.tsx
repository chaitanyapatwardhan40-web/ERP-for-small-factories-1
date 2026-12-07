import { uuidOr404 } from "@/lib/ids";
import { requireOrg } from "@/lib/tenancy";
import { StatementDocument } from "@/components/documents/statement";

export default async function PrintStatementPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  uuidOr404(customerId);
  const ctx = await requireOrg();
  return <StatementDocument orgId={ctx.orgId} customerId={customerId} />;
}
