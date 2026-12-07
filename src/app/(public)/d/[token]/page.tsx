import { notFound } from "next/navigation";
import { InvoiceDocument } from "@/components/documents/invoice";
import { OrderDocument } from "@/components/documents/order";
import { PoDocument } from "@/components/documents/po";
import { QuoteDocument } from "@/components/documents/quote";
import { StatementDocument } from "@/components/documents/statement";
import { parseDocumentToken } from "@/modules/messages/service";

export const metadata = { title: "Document" };

/** A document opened from an email: the signed link says which one, no sign-in needed. */
export default async function PublicDocumentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const doc = parseDocumentToken(token);
  if (!doc) notFound();
  switch (doc.kind) {
    case "quote":
      return <QuoteDocument orgId={doc.orgId} id={doc.id} />;
    case "order":
      return <OrderDocument orgId={doc.orgId} id={doc.id} />;
    case "po":
      return <PoDocument orgId={doc.orgId} id={doc.id} />;
    case "invoice":
      return <InvoiceDocument orgId={doc.orgId} id={doc.id} />;
    case "statement":
      return <StatementDocument orgId={doc.orgId} customerId={doc.id} />;
  }
}
