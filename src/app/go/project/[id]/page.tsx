import { notFound } from "next/navigation";
import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { customers, projectExpenses, projectTasks, projects, timeEntries } from "@/lib/db/schema";
import { fmtMoney } from "@/lib/money";
import { uuidOr404 } from "@/lib/ids";
import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Elapsed, PhotoInput, Stepper } from "@/components/go/controls";
import { Flash, GoCard, GoPage, GoRow, Label, bigInput, bigSelect } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goExpenseAction, goLogTimeAction, goTimerAction } from "@/modules/frontline/actions";
import { runningTimer } from "@/modules/frontline/work";

/** One project from a phone: the timer, hours after the fact, and expenses with the receipt. */
export default async function ProjectGoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ done?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const [row] = await db
    .select({ p: projects, customer: customers.name })
    .from(projects)
    .leftJoin(customers, eq(customers.id, projects.customerId))
    .where(and(eq(projects.id, id), eq(projects.orgId, ctx.orgId)));
  if (!row) notFound();
  const { p } = row;
  const [timer, tasks, recent, expenses] = await Promise.all([
    runningTimer(db, ctx.orgId, ctx.employee.id),
    db
      .select({ id: projectTasks.id, name: projectTasks.name })
      .from(projectTasks)
      .where(and(eq(projectTasks.projectId, p.id), eq(projectTasks.done, false)))
      .orderBy(asc(projectTasks.seq)),
    db
      .select()
      .from(timeEntries)
      .where(and(eq(timeEntries.projectId, p.id), eq(timeEntries.employeeId, ctx.employee.id)))
      .orderBy(desc(timeEntries.workDate), desc(timeEntries.createdAt))
      .limit(5),
    db.select().from(projectExpenses).where(eq(projectExpenses.projectId, p.id)).orderBy(desc(projectExpenses.expenseDate), desc(projectExpenses.createdAt)).limit(5),
  ]);
  const open = p.status === "planned" || p.status === "active" || p.status === "on_hold";
  const here = timer?.project.id === p.id ? timer : null;
  const elsewhere = timer && !here ? timer : null;
  return (
    <GoPage title={`${p.number} · ${p.name}`} back={{ href: "/go/projects", label: "Projects" }}>
      <Flash message={sp.done} />
      <GoCard>
        <div className="text-lg font-semibold">{row.customer}</div>
        <div className="text-base text-ink-2">
          {p.status.replaceAll("_", " ")}
          {p.dueDate ? ` · due ${p.dueDate}` : ""}
        </div>
        {p.notes ? <p className="mt-2 rounded border border-line bg-paper px-3 py-2 text-base">{p.notes}</p> : null}
      </GoCard>

      {here ? (
        <GoCard tone="live" title="Timer running">
          <div className="text-3xl">
            <Elapsed since={(here.entry.startedAt ?? new Date()).toISOString()} />
          </div>
          <form action={goTimerAction} className="mt-3">
            <input type="hidden" name="projectId" value={p.id} />
            <input type="hidden" name="stop" value={here.entry.id} />
            <button className="h-16 w-full rounded-lg bg-brand text-xl font-semibold text-white active:bg-brand-dark">Stop</button>
          </form>
        </GoCard>
      ) : open ? (
        <GoCard title="Timer">
          {elsewhere ? (
            <p className="mb-3 text-base text-ink-2">
              Your timer is running on{" "}
              <Link href={`/go/project/${elsewhere.project.id}`} className="underline">
                {elsewhere.project.number}
              </Link>
              . Starting here stops that one and logs its time.
            </p>
          ) : null}
          <form action={goTimerAction} className="space-y-3">
            <input type="hidden" name="projectId" value={p.id} />
            {tasks.length ? (
              <select name="taskId" className={bigSelect} defaultValue="">
                <option value="">No particular task</option>
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            ) : null}
            <button className="h-16 w-full rounded-lg bg-brand text-xl font-semibold text-white active:bg-brand-dark">Start the timer</button>
          </form>
        </GoCard>
      ) : (
        <GoCard>
          <p className="text-base text-ink-2">This project is {p.status}; time and expenses are closed.</p>
        </GoCard>
      )}

      {open ? (
        <GoCard title="Log hours">
          <ActionForm action={goLogTimeAction} className="space-y-3" large>
            <input type="hidden" name="projectId" value={p.id} />
            <Stepper name="hours" label="hours" defaultValue={1} step={0.5} />
            {tasks.length ? (
              <select name="taskId" className={bigSelect} defaultValue="">
                <option value="">No particular task</option>
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            ) : null}
            <input name="notes" className={bigInput} placeholder="What you did (optional)" />
            <SubmitButton size="lg" variant="secondary" className="w-full">
              Log hours for today
            </SubmitButton>
          </ActionForm>
        </GoCard>
      ) : null}

      {open ? (
        <GoCard title="Add an expense">
          <ActionForm action={goExpenseAction} className="space-y-3" large>
            <input type="hidden" name="projectId" value={p.id} />
            <div>
              <Label>Amount</Label>
              <input name="amount" inputMode="decimal" className={bigInput} placeholder="0.00" required />
            </div>
            <input name="description" className={bigInput} placeholder="What it was: parts, fuel, parking…" required />
            <PhotoInput name="photo" label="Photo of the receipt" />
            <SubmitButton size="lg" variant="secondary" className="w-full">
              Add the expense
            </SubmitButton>
          </ActionForm>
        </GoCard>
      ) : null}

      {recent.length ? (
        <GoCard title="Your last hours here">
          {recent.map((t) => (
            <GoRow key={t.id} title={`${t.workDate} · ${t.endedAt || !t.startedAt ? `${Number(t.hours).toFixed(1)} h` : "running"}`} detail={t.notes ?? undefined} />
          ))}
        </GoCard>
      ) : null}
      {expenses.length ? (
        <GoCard title="Latest expenses">
          {expenses.map((e) => (
            <GoRow key={e.id} title={`${fmtMoney(e.amount)} · ${e.description}`} detail={e.expenseDate} />
          ))}
        </GoCard>
      ) : null}
    </GoPage>
  );
}
