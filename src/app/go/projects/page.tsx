import { getDb } from "@/lib/db";
import { Elapsed } from "@/components/go/controls";
import { Empty, Flash, GoCard, GoPage, GoRow } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goTimerAction } from "@/modules/frontline/actions";
import { projectsFor, runningTimer } from "@/modules/frontline/work";

/** Projects to log time and expenses on: the ones this person worked on lately first. */
export default async function ProjectsPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireGo();
  const db = await getDb();
  const [list, timer] = await Promise.all([projectsFor(db, ctx.orgId, ctx.employee.id), runningTimer(db, ctx.orgId, ctx.employee.id)]);
  const mine = list.filter((p) => p.mine);
  const others = list.filter((p) => !p.mine);
  return (
    <GoPage title="Projects" back={{ href: "/go", label: "Home" }}>
      <Flash message={sp.done} />
      {timer ? (
        <GoCard tone="live" title="Timer running">
          <div className="text-lg font-semibold">
            {timer.project.number} · {timer.project.name}
          </div>
          <div className="mt-1 text-2xl">
            <Elapsed since={(timer.entry.startedAt ?? new Date()).toISOString()} />
          </div>
          <form action={goTimerAction} className="mt-3">
            <input type="hidden" name="projectId" value={timer.project.id} />
            <input type="hidden" name="stop" value={timer.entry.id} />
            <button className="h-14 w-full rounded-lg bg-brand text-lg font-semibold text-white">Stop the timer</button>
          </form>
        </GoCard>
      ) : null}
      {mine.length ? (
        <GoCard title="Yours">
          {mine.map((p) => (
            <GoRow key={p.p.id} href={`/go/project/${p.p.id}`} title={`${p.p.number} · ${p.p.name}`} detail={p.customer ?? undefined} />
          ))}
        </GoCard>
      ) : null}
      {others.length ? (
        <GoCard title={mine.length ? "Other open projects" : "Open projects"}>
          {others.map((p) => (
            <GoRow key={p.p.id} href={`/go/project/${p.p.id}`} title={`${p.p.number} · ${p.p.name}`} detail={p.customer ?? undefined} />
          ))}
        </GoCard>
      ) : null}
      {!list.length ? <Empty>No open projects.</Empty> : null}
    </GoPage>
  );
}
