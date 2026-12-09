import Link from "@/components/ui/link";
import { getDb } from "@/lib/db";
import { Badge, PageHeader } from "@/components/ui/page";
import { EDITION_INFO } from "@/lib/editions";
import { fmtDate } from "@/lib/money";
import { companiesForOperator } from "@/modules/billing/service";

const day = (d: Date | null | undefined) => (d ? fmtDate(d.toISOString().slice(0, 10)) : "");

/** Every company on this site with its version and where it stands; no records. */
export default async function OperatorCompaniesPage() {
  const list = await companiesForOperator(await getDb());
  const locked = list.filter((c) => c.access.state === "locked").length;
  return (
    <>
      <PageHeader title="Companies" description={`${list.length} on this site${locked ? `, ${locked} read-only` : ""}. Sample companies and practice copies are left out.`} />
      <table className="data rounded border border-line bg-white">
        <thead>
          <tr>
            <th>Company</th>
            <th>Version</th>
            <th>Billing</th>
            <th>State</th>
            <th className="num">People</th>
            <th>Signed up</th>
            <th>Running since</th>
          </tr>
        </thead>
        <tbody>
          {list.map((c) => {
            const r = c.access.row;
            return (
              <tr key={c.id}>
                <td>
                  <Link href={`/operator/companies/${c.id}`} className="text-brand hover:underline">
                    {c.name}
                  </Link>
                </td>
                <td>{c.access.edition ? EDITION_INFO[c.access.edition].label : ""}</td>
                <td>{r?.status === "manual" ? `invoice${r.manualUntil ? ` to ${fmtDate(r.manualUntil)}` : ""}` : r?.stripeSubscriptionId ? `Stripe, ${r.status.replace("_", " ")}` : r?.status === "trialing" ? `trial to ${day(r.trialEndsAt)}` : (r?.status ?? "")}</td>
                <td>
                  {c.access.state === "locked" ? <Badge tone="bad">read-only</Badge> : c.access.state === "trial" ? <Badge tone="info">{c.access.daysLeft} days left</Badge> : <Badge tone="good">open</Badge>}
                  {r?.compUntil ? <span className="ml-1 text-xs text-ink-3">free to {fmtDate(r.compUntil)}</span> : null}
                </td>
                <td className="num">{c.people}</td>
                <td>{day(c.createdAt)}</td>
                <td>{day(r?.goLiveAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
