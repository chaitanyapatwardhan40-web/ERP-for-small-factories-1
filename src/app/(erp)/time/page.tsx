import Link from "@/components/ui/link";
import { and, asc, eq, inArray } from "drizzle-orm";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { projects, customers } from "@/lib/db/schema";
import { pickEmployees } from "@/lib/pick";
import { Card, EmptyState, PageHeader, Stat } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select } from "@/components/ui/fields";
import { listProjects, runningTimers, timesheet } from "@/modules/projects/service";
import { deleteTimeAction, logTimeAction, startTimerAction, stopTimerAction } from "@/modules/projects/actions";
import { addDays, fmtDate, fmtMoney, fmtQty, today } from "@/lib/money";

export const metadata = { title: "Time & expenses" };

/** Monday of the week a date falls in. */
function weekStart(iso: string) {
  const d = new Date(`${iso}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return addDays(iso, -dow);
}

export default async function TimePage({ searchParams }: { searchParams: Promise<{ week?: string; who?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const from = weekStart(/^\d{4}-\d{2}-\d{2}$/.test(sp.week ?? "") ? sp.week! : today());
  const to = addDays(from, 6);
  const emps = await pickEmployees(db, ctx.orgId);
  const me = emps.find((e) => e.name === ctx.session.user.name);
  // Whoever runs the jobs wants the whole crew's week; someone logging their own time wants their own.
  const who = sp.who === "all" ? undefined : (sp.who ?? (can(ctx.role, "projects.edit") ? undefined : me?.id));
  const [rows, timers, open, unbilledRows] = await Promise.all([
    timesheet(db, ctx.orgId, { from, to, employeeId: who }),
    runningTimers(db, ctx.orgId),
    db
      .select({ id: projects.id, number: projects.number, name: projects.name, customerName: customers.name })
      .from(projects)
      .innerJoin(customers, eq(customers.id, projects.customerId))
      .where(and(eq(projects.orgId, ctx.orgId), inArray(projects.status, ["planned", "active"])))
      .orderBy(asc(projects.number)),
    listProjects(db, ctx.orgId, { status: "open" }),
  ]);
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const total = rows.reduce((s, r) => s + Number(r.t.hours), 0);
  const billable = rows.reduce((s, r) => s + (r.t.billable ? Number(r.t.hours) : 0), 0);
  const value = rows.reduce((s, r) => s + (r.t.billable ? Number(r.t.hours) * Number(r.t.billRate) : 0), 0);
  const byDay = days.map((d) => rows.filter((r) => r.t.workDate === d).reduce((s, r) => s + Number(r.t.hours), 0));
  // Everyone who logged time this week, busiest first, for the crew grid.
  const crew = [...new Map(rows.map((r) => [r.t.employeeId, r.employeeName])).entries()]
    .map(([id, name]) => ({ id, name, hours: rows.filter((r) => r.t.employeeId === id).reduce((n, r) => n + Number(r.t.hours), 0) }))
    .sort((a, b) => b.hours - a.hours);
  const toBill = unbilledRows.filter((r) => r.p.billing === "tm" && r.s.unbilled > 0).sort((a, b) => b.s.unbilled - a.s.unbilled);
  const self = `/time?week=${from}${sp.who ? `&who=${sp.who}` : ""}`;
  const dayName = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  return (
    <>
      <PageHeader
        title="Time & expenses"
        description={`Week of ${fmtDate(from)} to ${fmtDate(to)}`}
        actions={
          <div className="flex items-center gap-3 text-sm">
            <Link href={`/time?week=${addDays(from, -7)}${sp.who ? `&who=${sp.who}` : ""}`} className="text-brand hover:underline">
              ← Previous
            </Link>
            <Link href={`/time${sp.who ? `?who=${sp.who}` : ""}`} className="text-brand hover:underline">
              This week
            </Link>
            <Link href={`/time?week=${addDays(from, 7)}${sp.who ? `&who=${sp.who}` : ""}`} className="text-brand hover:underline">
              Next →
            </Link>
          </div>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Hours this week" value={fmtQty(total)} hint={who ? emps.find((e) => e.id === who)?.name : "everyone"} />
        <Stat label="Billable" value={fmtQty(billable)} hint={total > 0 ? `${((billable / total) * 100).toFixed(0)}% of hours` : "no hours yet"} />
        <Stat label="Worth" value={fmtMoney(value)} hint="billable hours at their rates" />
        <Stat label="Timers running" value={timers.length} tone={timers.length ? "warn" : undefined} hint={timers.length ? timers.map((t) => t.employeeName.split(" ")[0]).join(", ") : "none"} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Log time">
            {open.length && emps.length ? (
              <>
                <ActionForm action={logTimeAction} className="grid grid-cols-2 items-end gap-2 md:grid-cols-6">
                  <input type="hidden" name="returnTo" value={self} />
                  <input type="hidden" name="billablePresent" value="1" />
                  <div className="col-span-2">
                    <span className="mb-1 block text-xs text-ink-2">Project</span>
                    <Select name="projectId" required defaultValue="">
                      <option value="">Choose…</option>
                      {open.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.number} · {p.name} ({p.customerName})
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="col-span-2">
                    <span className="mb-1 block text-xs text-ink-2">Who</span>
                    <Select name="employeeId" required defaultValue={who ?? me?.id ?? emps[0]?.id}>
                      {emps.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Date</span>
                    <Input name="workDate" type="date" defaultValue={today() >= from && today() <= to ? today() : from} required />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Hours</span>
                    <Input name="hours" type="number" step="0.25" min="0.25" max="24" required />
                  </div>
                  <div className="col-span-2 md:col-span-4">
                    <Input name="notes" placeholder="What was done" />
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="billable" defaultChecked /> Billable
                  </label>
                  <SubmitButton>Log</SubmitButton>
                </ActionForm>
                <ActionForm action={startTimerAction} className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3">
                  <input type="hidden" name="returnTo" value={self} />
                  <span className="text-sm text-ink-2">Or start a timer:</span>
                  <Select name="projectId" required defaultValue="" className="w-auto">
                    <option value="">Project…</option>
                    {open.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.number} · {p.name}
                      </option>
                    ))}
                  </Select>
                  <Select name="employeeId" required defaultValue={who ?? me?.id ?? emps[0]?.id} className="w-auto">
                    {emps.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </Select>
                  <SubmitButton variant="secondary">Start</SubmitButton>
                </ActionForm>
              </>
            ) : (
              <EmptyState title={emps.length ? "No open projects" : "No people yet"} hint={emps.length ? "Create a project to log time against it." : "Add the people who log time under People."} />
            )}
          </Card>
          {timers.length ? (
            <Card title="Running now" padded={false}>
              <table className="data">
                <tbody>
                  {timers.map(({ t, employeeName, projectNumber, projectName }) => (
                    <tr key={t.id}>
                      <td>{employeeName}</td>
                      <td>
                        <Link href={`/projects/${t.projectId}`} className="font-medium text-brand hover:underline">
                          {projectNumber}
                        </Link>{" "}
                        <span className="text-ink-2">{projectName}</span>
                      </td>
                      <td className="text-ink-3">since {t.startedAt ? t.startedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : ""}</td>
                      <td className="text-right">
                        <form action={stopTimerAction}>
                          <input type="hidden" name="id" value={t.id} />
                          <input type="hidden" name="returnTo" value={self} />
                          <button type="submit" className="text-sm font-medium text-brand hover:underline">
                            Stop
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ) : null}
          <Card
            title="This week"
            padded={false}
            actions={
              <form action="/time" method="get" className="flex items-center gap-2">
                <input type="hidden" name="week" value={from} />
                <select name="who" defaultValue={who ?? "all"} className="rounded border border-line bg-white px-2 py-1 text-xs">
                  <option value="all">Everyone</option>
                  {emps.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
                <button type="submit" className="text-xs text-brand hover:underline">
                  Show
                </button>
              </form>
            }
          >
            <div className="grid grid-cols-7 border-b border-line text-center text-xs">
              {days.map((d, i) => (
                <div key={d} className={`px-1 py-2 ${d === today() ? "bg-brand-soft" : ""}`}>
                  <div className="text-ink-3">
                    {dayName(d)} {Number(d.slice(8))}
                  </div>
                  <div className={`mt-0.5 text-sm font-medium tabular-nums ${byDay[i] ? "" : "text-ink-3"}`}>{byDay[i] ? fmtQty(byDay[i]) : "—"}</div>
                </div>
              ))}
            </div>
            {!who && crew.length > 1 ? (
              <table className="data border-b border-line">
                <thead>
                  <tr>
                    <th>Person</th>
                    {days.map((d) => (
                      <th key={d} className="num">
                        {dayName(d)}
                      </th>
                    ))}
                    <th className="num">Week</th>
                  </tr>
                </thead>
                <tbody>
                  {crew.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <Link href={`/time?week=${from}&who=${c.id}`} className="font-medium text-brand hover:underline">
                          {c.name}
                        </Link>
                      </td>
                      {days.map((d) => {
                        const h = rows.filter((r) => r.t.employeeId === c.id && r.t.workDate === d).reduce((n, r) => n + Number(r.t.hours), 0);
                        return (
                          <td key={d} className={`num ${h ? "" : "text-ink-3"}`}>
                            {h ? fmtQty(h) : "—"}
                          </td>
                        );
                      })}
                      <td className="num font-medium">{fmtQty(c.hours)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {rows.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Who</th>
                    <th>Project</th>
                    <th>Notes</th>
                    <th className="num">Hours</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ t, employeeName, projectNumber, projectName }) => (
                    <tr key={t.id}>
                      <td>{fmtDate(t.workDate)}</td>
                      <td>{employeeName}</td>
                      <td>
                        <Link href={`/projects/${t.projectId}`} className="font-medium text-brand hover:underline">
                          {projectNumber}
                        </Link>{" "}
                        <span className="text-ink-2">{projectName}</span>
                      </td>
                      <td className="text-ink-2">{t.notes}</td>
                      <td className="num">
                        {t.startedAt && !t.endedAt ? <span className="text-warn">running</span> : fmtQty(t.hours)}
                        {!t.billable ? <span className="ml-1 text-xs text-ink-3">nb</span> : null}
                      </td>
                      <td className="text-right text-xs">
                        {t.billed ? (
                          <span className="text-good">billed</span>
                        ) : t.startedAt && !t.endedAt ? null : (
                          <form action={deleteTimeAction}>
                            <input type="hidden" name="id" value={t.id} />
                            <input type="hidden" name="returnTo" value={self} />
                            <button type="submit" className="text-ink-3 hover:text-bad">
                              Remove
                            </button>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">No time logged in this week.</p>
            )}
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Ready to invoice" padded={false}>
            {toBill.length ? (
              <table className="data">
                <tbody>
                  {toBill.slice(0, 12).map(({ p, customerName, s }) => (
                    <tr key={p.id}>
                      <td>
                        <Link href={`/projects/${p.id}`} className="font-medium text-brand hover:underline">
                          {p.number}
                        </Link>
                        <div className="text-xs text-ink-2">
                          {p.name} · {customerName}
                        </div>
                      </td>
                      <td className="num font-medium">{fmtMoney(s.unbilled)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">Nothing unbilled on time-and-materials projects.</p>
            )}
          </Card>
          <Card title="How this works">
            <ul className="list-inside list-disc space-y-1 text-sm text-ink-2">
              <li>Hours carry the project&apos;s bill rate, or the person&apos;s own, frozen when logged.</li>
              <li>Expenses go on the project page and bill on with the project&apos;s markup.</li>
              <li>Invoice from the project: every unbilled hour and expense up to a date, in one click.</li>
              <li>
                The assistant takes it too: <span className="font-mono">log 2.5 hours on PRJ-00003</span>.
              </li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
