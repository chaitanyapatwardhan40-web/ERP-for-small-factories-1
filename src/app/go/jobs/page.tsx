import { getDb } from "@/lib/db";
import { fmtDate, fmtQty } from "@/lib/money";
import Link from "@/components/ui/link";
import { Empty, GoPage, GoRow } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { jobsFor } from "@/modules/frontline/work";

export default async function JobsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireGo();
  const db = await getDb();
  const { jobs, filtered, total } = await jobsFor(db, ctx.orgId, ctx.employee.id, { all: sp.all === "1" });
  return (
    <GoPage
      title={filtered ? "My jobs" : "Jobs"}
      back={{ href: "/go", label: "Home" }}
      aside={
        filtered || sp.all === "1" ? (
          <Link href={sp.all === "1" ? "/go/jobs" : "/go/jobs?all=1"} className="mt-7 text-base text-brand">
            {sp.all === "1" ? "Mine" : `All ${total}`}
          </Link>
        ) : null
      }
    >
      {jobs.length ? (
        <div className="rounded-lg border border-line bg-white px-3">
          {jobs.map((j) => (
            <GoRow
              key={j.op.id}
              href={`/go/op/${j.op.id}`}
              title={`${j.woNumber} · ${j.op.name}`}
              detail={`${j.sku} · ${fmtQty(j.op.qtyComplete)} of ${fmtQty(j.woQty)} done${j.wc ? ` · ${j.wc}` : ""}${j.dueDate ? ` · due ${fmtDate(j.dueDate)}` : ""}`}
              right={
                <span className={`rounded-full px-3 py-1 text-sm ${j.op.status === "in_progress" ? "bg-brand-soft text-brand-dark" : "bg-paper text-ink-2"}`}>
                  {j.op.status === "in_progress" ? "started" : "ready"}
                </span>
              }
            />
          ))}
        </div>
      ) : (
        <Empty>No open jobs. Released work orders show up here.</Empty>
      )}
    </GoPage>
  );
}
