import { getDb } from "@/lib/db";
import { fmtDay, fmtQty } from "@/lib/money";
import Link from "@/components/ui/link";
import { Empty, GoPage, GoRow } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { jobsFor } from "@/modules/frontline/work";
import { dayWords } from "@/modules/schedule/service";

/** Each work center's jobs in the order the schedule runs them: the top of each list is what to run next. */
export default async function JobsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireGo();
  const db = await getDb();
  const { groups, filtered, total, today } = await jobsFor(db, ctx.orgId, ctx.employee.id, { all: sp.all === "1" });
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
      {groups.length ? (
        groups.map((g) => (
          <section key={g.id} data-center={g.name}>
            <h2 className="mb-1 flex items-baseline justify-between px-1 text-base font-semibold">
              {g.name}
              <span className="text-sm font-normal text-ink-3">{g.id === "outside" ? `${g.jobs.length} out or to send` : `next ${Math.min(3, g.jobs.length)} of ${g.jobs.length}`}</span>
            </h2>
            <div className="rounded-lg border border-line bg-white px-3">
              {g.jobs.map((j, i) => {
                const started = j.op.status === "in_progress";
                const when = j.plan ? (j.op.outsideVendorId ? `back ${dayWords(j.plan.endOn, today)}` : j.plan.startOn === j.plan.endOn ? dayWords(j.plan.endOn, today) : `${dayWords(j.plan.startOn, today)} to ${fmtDay(j.plan.endOn)}`) : null;
                return (
                  <GoRow
                    key={j.op.id}
                    href={`/go/op/${j.op.id}`}
                    title={
                      <>
                        {g.id !== "outside" ? <span className={`mr-2 inline-block w-5 text-center tabular-nums ${i < 3 ? "text-ink" : "text-ink-3"}`}>{i + 1}</span> : null}
                        {j.woNumber} · {j.op.name}
                      </>
                    }
                    detail={
                      <>
                        {j.sku} · {fmtQty(j.op.qtyComplete)} of {fmtQty(j.woQty)} done{when ? ` · ${when}` : ""}
                        {j.plan?.note && !started ? ` · ${j.plan.note}` : ""}
                        {j.plan && j.plan.daysLate > 0 ? <span className="font-medium text-bad"> · {j.plan.daysLate} {j.plan.daysLate === 1 ? "day" : "days"} late</span> : null}
                      </>
                    }
                    right={
                      <span className={`rounded-full px-3 py-1 text-sm ${started ? "bg-brand-soft text-brand-dark" : j.plan && !j.plan.here ? "bg-white text-ink-3" : "bg-paper text-ink-2"}`}>
                        {started ? "started" : j.op.outsideVendorId ? (j.plan?.out ? "out" : "to send") : j.plan && !j.plan.here ? "not here yet" : "ready"}
                      </span>
                    }
                  />
                );
              })}
            </div>
          </section>
        ))
      ) : (
        <Empty>No open jobs. Released work orders show up here.</Empty>
      )}
    </GoPage>
  );
}
