import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { uuidOr404 } from "@/lib/ids";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { customers, salesOrders } from "@/lib/db/schema";
import { pickCustomers, pickItems } from "@/lib/pick";
import { Card, DL, PageHeader } from "@/components/ui/page";
import { DocPreview } from "@/components/reading/doc-preview";
import { OrderReadForm } from "@/components/reading/order-read-form";
import { ReadDone, ReadNotes, SetAside, readerWords } from "@/components/reading/read-parts";
import { extractedOf, loadRead, orderProposalOf } from "@/modules/reading/service";
import { fmtMoney, today } from "@/lib/money";

export const metadata = { title: "Customer PO to enter" };

export default async function OrderReadPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ again?: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const read = await loadRead(db, ctx.orgId, id);
  if (!read || read.kind !== "order") notFound();
  const doc = extractedOf(read);
  const proposal = orderProposalOf(read);
  const waiting = read.status === "ready";
  // A PO sent through the portal belongs to its draft order and to the customer who sent it.
  const [draft] = read.orderId
    ? await db
        .select({ id: salesOrders.id, number: salesOrders.number, status: salesOrders.status, customerId: customers.id, customerName: customers.name })
        .from(salesOrders)
        .innerJoin(customers, eq(customers.id, salesOrders.customerId))
        .where(and(eq(salesOrders.id, read.orderId), eq(salesOrders.orgId, ctx.orgId)))
    : [];
  const [customerList, itemList, result] = await Promise.all([
    waiting && !draft ? pickCustomers(db, ctx.orgId) : Promise.resolve([]),
    waiting ? pickItems(db, ctx.orgId, { own: true }) : Promise.resolve([]),
    read.resultId ? db.select({ number: salesOrders.number }).from(salesOrders).where(and(eq(salesOrders.id, read.resultId), eq(salesOrders.orgId, ctx.orgId))).then((r) => r[0]) : Promise.resolve(undefined),
  ]);
  const from = draft?.customerName ?? customerList.find((c) => c.id === proposal.customerId)?.name ?? doc.partyName;
  const stale = waiting && draft && draft.status !== "draft";
  const facts: [string, string][] = [
    ...(doc.shipTo ? [["Ship to on the PO", doc.shipTo] as [string, string]] : []),
    ...(doc.terms ? [["Their terms", doc.terms] as [string, string]] : []),
    ...(doc.freight ? [["Freight on the PO", fmtMoney(doc.freight)] as [string, string]] : []),
    ...(doc.notes ? [["Notes on the PO", doc.notes] as [string, string]] : []),
  ];
  return (
    <>
      <PageHeader
        title={from ? `PO from ${from}` : "A customer's PO"}
        crumbs={draft ? [{ href: `/orders/${draft.id}`, label: draft.number }] : [{ href: "/orders", label: "Sales orders" }]}
        description={readerWords(read)}
        actions={waiting ? <SetAside readId={read.id} /> : null}
      />
      {waiting ? (
        <ReadNotes
          read={read}
          again={sp.again === "1"}
          notes={[...proposal.notes, ...(stale ? [`${draft.number} is ${draft.status.replaceAll("_", " ")} now, so this reading can no longer fill it in.`] : [])]}
          addParty={!draft && !proposal.customerId && doc.partyName && can(ctx.role, "master.edit") ? { name: doc.partyName, kind: "customer" } : null}
        />
      ) : (
        <ReadDone read={read} href={read.resultId ? `/orders/${read.resultId}` : null} label={result ? `order ${result.number}` : "an order"} />
      )}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Card className="self-start xl:sticky xl:top-4">
          <DocPreview read={read} />
        </Card>
        {waiting && !stale ? (
          <div className="space-y-4">
            <Card>
              <OrderReadForm
                readId={read.id}
                doc={doc}
                proposal={proposal}
                customers={customerList.map((c) => ({ id: c.id, name: c.name }))}
                items={itemList.map((i) => ({ id: i.id, sku: i.sku, name: i.name, salesPrice: i.salesPrice }))}
                fixedCustomer={draft ? { id: draft.customerId, name: draft.customerName } : null}
                draftNumber={draft?.number ?? null}
                today={today()}
                canRecord={can(ctx.role, "sales.edit")}
              />
            </Card>
            {facts.length ? (
              <Card title="Also on the PO">
                <DL rows={facts} />
              </Card>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
