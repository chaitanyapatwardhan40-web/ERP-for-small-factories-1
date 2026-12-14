import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { listLots, lotCounts } from "@/modules/trace/service";
import { listSerials, serialCounts } from "@/modules/contract/serials";
import { Badge, Card, EmptyState, PageHeader, Tabs } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/fields";
import { fmtDate } from "@/lib/money";
import { qtyWords } from "@/lib/units";

export const metadata = { title: "Lots and certs" };

const FROM = ["vendors", "customers", "here", "serials"] as const;
type From = (typeof FROM)[number];

export default async function LotsPage({ searchParams }: { searchParams: Promise<{ q?: string; from?: string }> }) {
  const sp = await searchParams;
  const q = sp.q?.trim() || undefined;
  const ctx = await requireOrg();
  const db = await getDb();
  const from: From = (FROM as readonly string[]).includes(sp.from ?? "") ? (sp.from as From) : "vendors";
  const serialsTab = from === "serials";
  const [rows, counts, units, unitCounts] = await Promise.all([
    serialsTab ? Promise.resolve([]) : listLots(db, ctx.orgId, q, 300, from),
    lotCounts(db, ctx.orgId),
    serialsTab ? listSerials(db, ctx.orgId, { q, limit: 300 }) : Promise.resolve([]),
    serialCounts(db, ctx.orgId),
  ]);
  const tabs = [
    { href: "/lots", label: `From vendors (${counts.vendors})` },
    ...(counts.customers ? [{ href: "/lots?from=customers", label: `From customers (${counts.customers})` }] : []),
    { href: "/lots?from=here", label: `Made or counted in here (${counts.here})` },
    ...(unitCounts.all ? [{ href: "/lots?from=serials", label: `Serial numbers (${unitCounts.all})` }] : []),
  ];
  return (
    <>
      <PageHeader
        title="Lots and certs"
        description={
          serialsTab
            ? `Every unit that was given a serial number, with the job that made it and the shipment it left on. ${unitCounts.here} of ${unitCounts.all} ${unitCounts.all === 1 ? "is" : "are"} still here.`
            : `Every heat and lot, with its cert. Open one to see the jobs it went into and the shipments it left on.${counts.noCert ? ` ${counts.noCert} from vendors ${counts.noCert === 1 ? "has" : "have"} no cert on file.` : ""}`
        }
      />
      <Tabs tabs={tabs} current={serialsTab ? "/lots?from=serials" : q ? "" : from === "vendors" ? "/lots" : `/lots?from=${from}`} />
      <form className="mb-4 flex max-w-md gap-2">
        {serialsTab ? <input type="hidden" name="from" value="serials" /> : null}
        <Input name="q" defaultValue={q ?? ""} placeholder={serialsTab ? "Serial number, or a part number" : "Heat or lot number, or a part number"} aria-label={serialsTab ? "Find a serial number" : "Find a lot"} />
        <Button type="submit" variant="secondary">
          Find
        </Button>
      </form>
      {serialsTab ? (
        units.length ? (
          <Card padded={false}>
            <table className="data" data-serial-list>
              <thead>
                <tr>
                  <th>Serial number</th>
                  <th>Part</th>
                  <th>Made on</th>
                  <th>BOM rev</th>
                  <th>Where it is</th>
                  <th>Shipment</th>
                </tr>
              </thead>
              <tbody>
                {units.map((u) => (
                  <tr key={u.id} data-serial={u.serial}>
                    <td className="whitespace-nowrap font-mono text-xs font-medium">{u.serial}</td>
                    <td>
                      <Link href={`/items/${u.itemId}`} className="text-brand hover:underline">
                        {u.sku}
                      </Link>{" "}
                      <span className="text-ink-3">{u.name}</span>
                    </td>
                    <td className="whitespace-nowrap">
                      {u.woId ? (
                        <Link href={`/work-orders/${u.woId}`} className="text-brand hover:underline">
                          {u.woNumber}
                        </Link>
                      ) : (
                        "—"
                      )}
                      {u.madeOn ? <span className="text-ink-3"> · {fmtDate(u.madeOn)}</span> : null}
                    </td>
                    <td>{u.bomRev ?? "—"}</td>
                    <td className="whitespace-nowrap">{u.state === "shipped" ? <Badge tone="good">shipped</Badge> : u.state === "packed" ? <Badge tone="info">packed</Badge> : <span className="text-ink-2">on the shelf</span>}</td>
                    <td className="whitespace-nowrap">
                      {u.shipmentId ? (
                        <>
                          <Link href={`/shipments/${u.shipmentId}`} className="text-brand hover:underline">
                            {u.shipmentNumber}
                          </Link>
                          <span className="text-ink-3">
                            {" "}
                            · {u.customer}
                            {u.shippedAt ? ` · ${fmtDate(u.shippedAt)}` : ""}
                          </span>{" "}
                          <Link href={`/print/coc/${u.shipmentId}`} className="text-xs text-brand hover:underline">
                            certificate
                          </Link>
                        </>
                      ) : (
                        <span className="text-ink-3">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : (
          <EmptyState title={q ? `No serial number like "${q}"` : "No units numbered yet"} hint={q ? "Try part of the number." : "Turn on serial numbers on a made part: its units are numbered when a job is completed."} />
        )
      ) : rows.length ? (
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
                  <td>{r.vendor ?? (r.customer ? `${r.customer} (their part)` : <span className="text-ink-3">here</span>)}</td>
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
          title={q ? `No lot like "${q}"` : from === "here" ? "Nothing made or counted in under a lot number yet" : from === "customers" ? "No lots of customers' parts yet" : "No lots from vendors yet"}
          hint={q ? "Try part of the number." : from === "here" ? "A finished job puts its parts on the shelf under the job's number." : from === "customers" ? "Type the lot on the customer's label when their parts are received." : "Type the heat or lot number when material is received and it shows here."}
        />
      )}
    </>
  );
}
