import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { uuidOr404 } from "@/lib/ids";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { PrintDoc } from "@/components/print";
import { QrCode } from "@/components/qr";
import { fmtDate, fmtQty } from "@/lib/money";
import { CountError, booksNow, countDetail } from "@/modules/counts/service";

export const metadata = { title: "Count sheet" };

/** A count sheet for people counting on paper; a blind sheet leaves the book out. */
export default async function PrintCountSheetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const detail = await countDetail(db, ctx.orgId, id).catch((e) => {
    if (e instanceof CountError) return null;
    throw e;
  });
  if (!detail) notFound();
  const { session: s, lines } = detail;
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  const books = s.blind ? new Map<string, number>() : await booksNow(db, ctx.orgId, s.id);
  return (
    <PrintDoc
      title="Count sheet"
      number={s.number}
      org={org}
      meta={[
        ["What", s.scope],
        ["Started", fmtDate(s.createdAt)],
        ["Lines", String(lines.length)],
        ["Book shown", s.blind ? "no (blind count)" : "yes"],
      ]}
      party={{ label: "Counted by", name: "" }}
      notes={s.notes}
      qr={<QrCode kind="count" code={s.number} caption="Scan to count" />}
      footer="Count what is on the shelf, not what the label says. Write a found item on a blank line with its place."
    >
      <table className="data">
        <thead>
          <tr>
            <th>Place</th>
            <th>Part</th>
            <th>Description</th>
            <th>Lot</th>
            <th>Unit</th>
            {s.blind ? null : <th className="num">Book</th>}
            <th className="w-24">Counted</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id} className="h-9">
              <td className="font-mono text-xs">{l.location}</td>
              <td className="font-mono text-xs">{l.sku}</td>
              <td>{l.name}</td>
              <td>{l.lotNumber ?? ""}</td>
              <td>{l.uom}</td>
              {s.blind ? null : <td className="num">{fmtQty(l.bookQty ?? books.get(l.id) ?? 0)}</td>}
              <td className="border-b border-ink">{l.countedQty === null ? "" : fmtQty(l.countedQty)}</td>
            </tr>
          ))}
          {[0, 1, 2].map((i) => (
            <tr key={`blank-${i}`} className="h-9">
              <td colSpan={s.blind ? 5 : 6}></td>
              <td className="border-b border-ink"></td>
            </tr>
          ))}
        </tbody>
      </table>
    </PrintDoc>
  );
}
