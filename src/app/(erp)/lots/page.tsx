import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { listLots, lotCounts } from "@/modules/trace/service";
import { Card, EmptyState, PageHeader, Tabs } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/fields";
import { fmtDate } from "@/lib/money";
import { qtyWords } from "@/lib/units";

export const metadata = { title: "Lots and certs" };

export default async function LotsPage({ searchParams }: { searchParams: Promise<{ q?: string; from?: string }> }) {
  const { q, from } = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const here = from === "here";
  const [rows, counts] = await Promise.all([listLots(db, ctx.orgId, q, 300, here ? "here" : "vendors"), lotCounts(db, ctx.orgId)]);
  return (
    <>
      <PageHeader
        title="Lots and certs"
        description={`Every heat and lot, with its cert. Open one to see the jobs it went into and the shipments it left on.${counts.noCert ? ` ${counts.noCert} from vendors ${counts.noCert === 1 ? "has" : "have"} no cert on file.` : ""}`}
      />
      <Tabs
        tabs={[
          { href: "/lots", label: `From vendors (${counts.vendors})` },
          { href: "/lots?from=here", label: `Made or counted in here (${counts.here})` },
        ]}
        current={q ? "" : here ? "/lots?from=here" : "/lots"}
      />
      <form className="mb-4 flex max-w-md gap-2">
        <Input name="q" defaultValue={q ?? ""} placeholder="Heat or lot number, or a part number" aria-label="Find a lot" />
        <Button type="submit" variant="secondary">
          Find
        </Button>
      </form>
      {rows.length ? (
        <Card padded={false}>
          <table className="data" data-lots>
            <thead>
              <tr>
                <th>Heat / lot</th>
                <th>Part</th>
                <th>From</th>
                <th>In</th>
                <th className="num">Quantity in</th>
                <th className="num">On the shelf</th>
                <th>Cert</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.lot.id}>
                  <td>
                    <Link href={`/lots/${r.lot.id}`} className="font-medium text-brand hover:underline">
                      {r.lot.lotNumber}
                    </Link>
                  </td>
                  <td>
                    {r.sku} <span className="text-ink-3">{r.name}</span>
                  </td>
                  <td>{r.vendor ?? <span className="text-ink-3">here</span>}</td>
                  <td className="whitespace-nowrap">{fmtDate(r.lot.receivedAt)}</td>
                  <td className="num whitespace-nowrap">{qtyWords(Number(r.lot.qtyReceived), r.uom)}</td>
                  <td className="num whitespace-nowrap">{r.onHand > 0 ? qtyWords(r.onHand, r.uom) : <span className="text-ink-3">none</span>}</td>
                  <td className="whitespace-nowrap">{r.certs ? "on file" : r.vendor ? <span className="text-warn">not on file</span> : <span className="text-ink-3">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : (
        <EmptyState
          title={q ? `No lot like "${q}"` : here ? "Nothing made or counted in under a lot number yet" : "No lots from vendors yet"}
          hint={q ? "Try part of the number." : here ? "A finished job puts its parts on the shelf under the job's number." : "Type the heat or lot number when material is received and it shows here."}
        />
      )}
    </>
  );
}
