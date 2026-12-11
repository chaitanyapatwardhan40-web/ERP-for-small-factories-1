import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { customers, items, orgs, quoteLines, quotes } from "@/lib/db/schema";
import { PrintDoc } from "@/components/print";
import { lineAmount } from "@/modules/sales/service";
import { fmtDate, fmtMoney, fmtQty, fmtUnitPrice } from "@/lib/money";

/** The printable document, rendered for the signed-in company or for a public link. */
export async function QuoteDocument({ orgId, id }: { orgId: string; id: string }) {
  const db = await getDb();
  const [row] = await db.select({ q: quotes, customer: customers }).from(quotes).innerJoin(customers, eq(customers.id, quotes.customerId)).where(and(eq(quotes.id, id), eq(quotes.orgId, orgId)));
  if (!row) notFound();
  const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
  const rows = await db
    .select({ l: quoteLines, sku: items.sku, rev: items.revision, drawing: items.drawingNumber })
    .from(quoteLines)
    .leftJoin(items, eq(items.id, quoteLines.itemId))
    .where(eq(quoteLines.quoteId, row.q.id))
    .orderBy(asc(quoteLines.lineNo));
  const several = rows.some(({ l }) => l.breaks.length);
  const a = row.customer.billingAddress;
  return (
    <PrintDoc
      title="Quotation"
      number={row.q.number}
      org={org}
      meta={[
        ["Date", fmtDate(row.q.quoteDate)],
        ["Valid until", fmtDate(row.q.validUntil) || "30 days"],
        ["Your RFQ", row.q.customerRfq ?? "—"],
      ]}
      party={{ label: "Quoted to", name: row.customer.name, lines: [row.q.contactName ? `Attn: ${row.q.contactName}` : undefined, a?.line1, [a?.city, a?.state, a?.postalCode].filter(Boolean).join(" "), row.customer.email].filter(Boolean) as string[] }}
      notes={row.q.notes}
      terms={row.q.terms ?? org?.settings.documents?.quoteTerms}
    >
      <table className="data">
        <thead>
          <tr>
            <th>#</th>
            <th>Description</th>
            <th className="num">Qty</th>
            <th className="num">Unit price</th>
            <th className="num">Amount</th>
            <th className="num">Lead time</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ l, sku, rev, drawing }) => {
            // The customer's part number and revision, as their drawing has them.
            const part = l.partNo || drawing || sku;
            const partRev = l.revision || rev;
            return [
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td>
                  {part ? (
                    <div className="font-medium">
                      {part}
                      {partRev ? ` rev ${partRev}` : ""}
                    </div>
                  ) : null}
                  {l.description}
                </td>
                <td className="num">{fmtQty(l.qty)}</td>
                <td className="num">{fmtUnitPrice(l.unitPrice)}</td>
                <td className="num">{fmtMoney(lineAmount(Number(l.qty), Number(l.unitPrice), Number(l.discountPct)))}</td>
                <td className="num">{l.leadTimeDays} days</td>
              </tr>,
              ...l.breaks.map((b) => (
                <tr key={`${l.id}-${b.qty}`} className="text-ink-2">
                  <td></td>
                  <td className="text-xs">or</td>
                  <td className="num">{fmtQty(b.qty)}</td>
                  <td className="num">{fmtUnitPrice(b.unitPrice)}</td>
                  <td className="num">{fmtMoney(lineAmount(b.qty, b.unitPrice, Number(l.discountPct)))}</td>
                  <td></td>
                </tr>
              )),
            ];
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4} className="text-right font-semibold">
              Total{several ? <span className="font-normal"> at the first quantity of each line</span> : null}
            </td>
            <td className="num font-semibold">{fmtMoney(row.q.subtotal)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
    </PrintDoc>
  );
}
