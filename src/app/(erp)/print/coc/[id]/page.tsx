import { uuidOr404 } from "@/lib/ids";
import { requireOrg } from "@/lib/tenancy";
import { CocDocument } from "@/components/documents/coc";

/** Certificate of conformance for a shipment: the parts, and the material, process and inspection records behind them. */
export default async function PrintCocPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  // Signed in, each record opens straight from the certificate.
  return <CocDocument orgId={ctx.orgId} id={id} links={{ file: (a) => `/api/files/${a}`, inspection: (i) => `/print/inspection/${i}` }} />;
}
