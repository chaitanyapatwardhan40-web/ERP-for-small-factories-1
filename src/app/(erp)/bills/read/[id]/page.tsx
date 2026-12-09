import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { uuidOr404 } from "@/lib/ids";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { vendorBills } from "@/lib/db/schema";
import { pickVendors } from "@/lib/pick";
import { Card, PageHeader } from "@/components/ui/page";
import { DocPreview } from "@/components/reading/doc-preview";
import { BillReadForm } from "@/components/reading/bill-read-form";
import { ReadDone, ReadNotes, SetAside, readerWords } from "@/components/reading/read-parts";
import { billablePos, billProposalOf, extractedOf, loadRead } from "@/modules/reading/service";
import { today } from "@/lib/money";

export const metadata = { title: "Vendor bill to record" };

/** The lines add up live on the form, so the reader's notes about the sums are left to it. */
const SUMS = /^(The lines add up to|Lines, freight and tax come to)/;

export default async function BillReadPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ again?: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const read = await loadRead(db, ctx.orgId, id);
  if (!read || read.kind !== "bill") notFound();
  const doc = extractedOf(read);
  const proposal = billProposalOf(read);
  const waiting = read.status === "ready";
  const [vendorList, pos, result] = await Promise.all([
    waiting ? pickVendors(db, ctx.orgId) : Promise.resolve([]),
    waiting ? billablePos(db, ctx.orgId) : Promise.resolve([]),
    read.resultId ? db.select({ number: vendorBills.number }).from(vendorBills).where(and(eq(vendorBills.id, read.resultId), eq(vendorBills.orgId, ctx.orgId))).then((r) => r[0]) : Promise.resolve(undefined),
  ]);
  const from = vendorList.find((v) => v.id === proposal.vendorId)?.name ?? doc.partyName;
  return (
    <>
      <PageHeader
        title={from ? `Bill from ${from}` : "A vendor's bill"}
        crumbs={[{ href: "/bills", label: "Vendor bills" }]}
        description={readerWords(read)}
        actions={waiting ? <SetAside readId={read.id} books /> : null}
      />
      {waiting ? (
        <ReadNotes
          read={read}
          again={sp.again === "1"}
          notes={proposal.notes.filter((n) => !SUMS.test(n))}
          addParty={!proposal.vendorId && doc.partyName && can(ctx.role, "master.edit") ? { name: doc.partyName, kind: "vendor" } : null}
        />
      ) : (
        <ReadDone read={read} href={read.resultId ? `/bills/${read.resultId}` : null} label={result ? `bill ${result.number}` : "a bill"} />
      )}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Card className="self-start xl:sticky xl:top-4">
          <DocPreview read={read} />
        </Card>
        {waiting ? (
          <Card>
            <BillReadForm readId={read.id} doc={doc} proposal={proposal} vendors={vendorList.map((v) => ({ id: v.id, name: v.name }))} pos={pos} today={today()} canRecord={can(ctx.role, "books.edit")} />
          </Card>
        ) : null}
      </div>
    </>
  );
}
