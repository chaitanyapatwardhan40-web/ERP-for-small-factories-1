import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { listProjects } from "@/modules/projects/service";
import { Card, EmptyState, PageHeader, Stat, StatusBadge } from "@/components/ui/page";
import { LinkButton } from "@/components/ui/button";
import { ListToolbar } from "@/components/ui/list-toolbar";
import { fmtDate, fmtMoney, fmtQty, today } from "@/lib/money";

export const metadata = { title: "Projects" };

const FILTERS: [string, string][] = [
  ["open", "Open"],
  ["active", "Active"],
  ["on_hold", "On hold"],
  ["complete", "Complete"],
  ["", "All"],
];

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ f?: string; q?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const f = sp.f ?? "open";
  const rows = await listProjects(db, ctx.orgId, { status: f || undefined, q: sp.q });
  const t = today();
  const unbilled = rows.reduce((s, r) => s + (r.p.billing === "tm" ? r.s.unbilled : 0), 0);
  const hours = rows.reduce((s, r) => s + r.s.hours, 0);
  const over = rows.filter((r) => (r.s.budgetUsedPct ?? 0) > 100 || (r.s.hoursUsedPct ?? 0) > 100).length;
  return (
    <>
      <PageHeader title="Projects" description={`${rows.length} ${FILTERS.find((x) => x[0] === f)?.[1].toLowerCase() ?? "projects"}`} actions={<LinkButton href="/projects/new">New project</LinkButton>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Unbilled time & expenses" value={fmtMoney(unbilled)} hint="ready to invoice" tone={unbilled > 0 ? "warn" : undefined} />
        <Stat label="Hours logged" value={fmtQty(hours)} hint="on the projects shown" />
        <Stat label="Over budget" value={over} tone={over ? "bad" : "good"} hint="hours or amount past the budget" />
        <Stat label="Late" value={rows.filter((r) => r.p.dueDate && r.p.dueDate < t && !["complete", "cancelled"].includes(r.p.status)).length} hint="past the due date" />
      </div>
      <div className="mb-3 flex gap-1">
        {FILTERS.map(([v, label]) => (
          <Link key={v || "all"} href={`/projects?f=${v}`} className={`rounded-full border px-3 py-1 text-xs ${f === v ? "border-brand bg-brand-soft text-brand-dark" : "border-line bg-white text-ink-2"}`}>
            {label}
          </Link>
        ))}
      </div>
      <ListToolbar action="/projects" q={sp.q} params={{ f: sp.f, q: sp.q }} />
      {rows.length ? (
        <Card padded={false}>
          <table className="data">
            <thead>
              <tr>
                <th>Project</th>
                <th>Customer</th>
                <th>Billing</th>
                <th>Due</th>
                <th className="num">Hours</th>
                <th className="num">Cost</th>
                <th className="num">Billed</th>
                <th className="num">Unbilled</th>
                <th className="num">Margin</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, customerName, s }) => {
                const late = p.dueDate && p.dueDate < t && !["complete", "cancelled"].includes(p.status);
                return (
                  <tr key={p.id}>
                    <td>
                      <Link href={`/projects/${p.id}`} className="font-medium text-brand hover:underline">
                        {p.number}
                      </Link>
                      <div className="text-xs text-ink-2">{p.name}</div>
                    </td>
                    <td>{customerName}</td>
                    <td className="text-xs text-ink-2">{p.billing === "fixed" ? `Fixed ${fmtMoney(p.budgetAmount)}` : "Time & materials"}</td>
                    <td className={late ? "font-medium text-bad" : ""}>{fmtDate(p.dueDate)}</td>
                    <td className={`num ${(s.hoursUsedPct ?? 0) > 100 ? "text-bad" : ""}`}>
                      {fmtQty(s.hours)}
                      {Number(p.budgetHours) > 0 ? <span className="text-ink-3"> / {fmtQty(p.budgetHours)}</span> : null}
                    </td>
                    <td className="num">{fmtMoney(s.cost)}</td>
                    <td className="num">{fmtMoney(s.billed)}</td>
                    <td className="num">{p.billing === "tm" ? fmtMoney(s.unbilled) : <span className="text-ink-3">{fmtMoney(s.unbilled)} left</span>}</td>
                    <td className={`num ${s.margin < 0 ? "text-bad" : ""}`}>
                      {fmtMoney(s.margin)}
                      {s.marginPct !== null ? <span className="text-ink-3"> · {s.marginPct.toFixed(0)}%</span> : null}
                    </td>
                    <td>
                      <StatusBadge status={p.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      ) : (
        <EmptyState title="No projects here" hint="A project holds the time, expenses and invoices for one job for one customer." action={<LinkButton href="/projects/new">New project</LinkButton>} />
      )}
    </>
  );
}
