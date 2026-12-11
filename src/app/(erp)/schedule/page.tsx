import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { can } from "@/lib/roles";
import { pickItems } from "@/lib/pick";
import { WEEKDAYS } from "@/lib/schedule";
import { fmtDay, fmtQty } from "@/lib/money";
import { Badge, Card, EmptyState, PageHeader, Stat, StatusBadge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Select } from "@/components/ui/fields";
import { LinkButton } from "@/components/ui/button";
import { Queue, type QueueItem } from "@/components/schedule/queue";
import { askShipDateAction, clearQueueOrderAction } from "@/modules/schedule/actions";
import { dayWords, jobWords, loadSchedule, type JobPlan, type StepPlan } from "@/modules/schedule/service";

export const metadata = { title: "Schedule" };

const span = (s: Pick<StepPlan, "startOn" | "endOn">, today: string) => (s.startOn === s.endOn ? dayWords(s.endOn, today) : `${dayWords(s.startOn, today)} to ${fmtDay(s.endOn)}`);
const whoFor = (j: JobPlan) => j.order?.customer ?? "stock";
const late = (n: number) => `${n} ${n === 1 ? "day" : "days"} late`;

/**
 * When every open job's steps will run: each work center's queue in the order
 * it takes them, with the days the plan gives each step. The dates come from
 * the hours a day each work center runs and the days the shop works.
 */
export default async function SchedulePage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const [s, parts] = await Promise.all([loadSchedule(db, ctx.orgId), pickItems(db, ctx.orgId)]);
  const canEdit = can(ctx.role, "production.edit") && !ctx.locked;
  const lateJobs = s.jobs.filter((j) => j.daysLate > 0).sort((a, b) => b.daysLate - a.daysLate || a.number.localeCompare(b.number));
  const waiting = s.jobs.filter((j) => j.waitsUntil && j.waitsFor !== "held");
  const out = s.outside.filter((r) => r.step.out);
  const busy = s.centers.filter((c) => c.rows.length);
  const askable = parts.filter((p) => p.type === "make" || p.type === "buy");
  // Monday first, the way a working week is said: "Monday to Friday", or the days named when they are not in a row.
  const week = [1, 2, 3, 4, 5, 6, 0].filter((d) => s.calendar.days.includes(d));
  const inRow = week.every((d, i) => i === 0 || [1, 2, 3, 4, 5, 6, 0].indexOf(d) === [1, 2, 3, 4, 5, 6, 0].indexOf(week[i - 1]) + 1);
  const works = week.length === 7 ? "every day" : week.length > 2 && inRow ? `${WEEKDAYS[week[0]]} to ${WEEKDAYS[week[week.length - 1]]}` : week.map((d) => WEEKDAYS[d]).join(", ");
  const daysOff = s.calendar.closed.filter((d) => d >= s.today).length;

  if (!s.jobs.length) {
    return (
      <>
        <PageHeader title="Schedule" />
        <EmptyState title="Nothing on the schedule" hint="Create a work order for a part with a routing and its steps get their dates here, by work center." action={<LinkButton href="/work-orders/new">New work order</LinkButton>} />
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="Schedule"
        description={
          <>
            When each step will run, from the hours a day each work center has. The shop works {works}
            {daysOff ? `, with ${daysOff} ${daysOff === 1 ? "day" : "days"} off coming up` : ""}.{" "}
            {can(ctx.role, "settings.edit") ? (
              <Link href="/settings#working-days" className="text-brand hover:underline">
                Working days
              </Link>
            ) : null}
          </>
        }
        actions={
          <LinkButton href="/items/work-centers" variant="secondary" size="sm">
            Work centers
          </LinkButton>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Open jobs" value={s.jobs.length} hint={`${s.jobs.filter((j) => j.status === "planned").length} not released`} />
        <Stat label="Will be late" value={lateJobs.length} tone={lateJobs.length ? "bad" : "good"} hint={lateJobs.length ? "past their due date as planned" : "every job makes its date"} />
        <Stat label="Waiting for material" value={waiting.length} tone={waiting.length ? "warn" : undefined} hint={waiting.length ? "start when it is in" : "all on the shelf"} />
        <Stat label="Out at vendors" value={out.length} hint={out.length ? `next back ${dayWords(out[0].step.endOn, s.today)}` : "nothing out"} />
      </div>

      {lateJobs.length ? (
        <Card title="Will miss its date" className="mb-4" padded={false}>
          <ul className="divide-y divide-line" data-late-jobs>
            {lateJobs.map((j) => (
              <li key={j.woId} className="px-4 py-2.5 text-sm" data-job={j.number}>
                <div className="flex flex-wrap items-center gap-x-2">
                  <Link href={`/work-orders/${j.woId}`} className="font-medium text-brand hover:underline">
                    {j.number}
                  </Link>
                  <span>
                    {j.sku} × {fmtQty(j.qty)}
                  </span>
                  <span className="text-ink-3">{whoFor(j)}</span>
                  <Badge tone="bad">{late(j.daysLate)}</Badge>
                </div>
                <div className="text-ink-2">
                  Due {fmtDay(j.due)}, done {fmtDay(j.finishOn)}. <span className="text-ink-3">{jobWords(j)}</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card title="When could it ship?" className="mb-4">
        <ActionForm action={askShipDateAction} keep="all" className="flex flex-wrap items-end gap-3">
          <Field label="Part" className="min-w-56 flex-1">
            <Select name="itemId" required defaultValue="">
              <option value="">Choose a part</option>
              {askable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} · {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Quantity" className="w-28">
            <Input name="qty" type="number" min="0" step="any" required defaultValue={1} />
          </Field>
          <SubmitButton variant="secondary">Ask</SubmitButton>
          <p className="basis-full text-xs text-ink-3">The first day it could leave if it were ordered today: behind the jobs that cannot wait, ahead of the ones that can. Nothing is saved.</p>
        </ActionForm>
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        {busy.map((c) => {
          // In the order the steps will run, the same as on the floor's screens.
          const items: QueueItem[] = c.next.map((r) => ({
            opId: r.step.opId,
            woId: r.job.woId,
            number: r.job.number,
            part: `${r.job.sku} × ${fmtQty(r.job.qty)}`,
            who: whoFor(r.job),
            step: r.step.name,
            hours: fmtQty(Math.round(r.step.hoursLeft * 10) / 10),
            when: span(r.step, s.today),
            note: r.note,
            running: r.step.status === "in_progress",
            planned: r.job.status === "planned",
            due: r.job.due ? fmtDay(r.job.due) : null,
            daysLate: r.job.daysLate,
          }));
          return (
            <Card
              key={c.id}
              padded={false}
              title={
                <span className="flex flex-wrap items-baseline gap-x-2">
                  {c.name}
                  <span className="text-xs font-normal text-ink-3">
                    {fmtQty(Math.round(c.loadHours * 10) / 10)} h at {fmtQty(c.hoursPerDay)} h a day · clear {dayWords(c.freeOn, s.today)}
                  </span>
                </span>
              }
              actions={
                c.manual && canEdit ? (
                  <ActionForm action={clearQueueOrderAction}>
                    <input type="hidden" name="centerId" value={c.id} />
                    <SubmitButton variant="ghost" size="sm">
                      Back to due-date order
                    </SubmitButton>
                  </ActionForm>
                ) : c.manual ? (
                  <span className="text-xs text-ink-3">Order set by hand</span>
                ) : null
              }
            >
              <div data-center={c.code}>
                <Queue centerId={c.id} name={c.name} items={items} canEdit={canEdit} />
              </div>
            </Card>
          );
        })}
      </div>
      {canEdit ? (
        <p className="mt-2 text-xs text-ink-3">
          Each list is in the order the steps will run. Drag a row, or use its arrows, to change it, and every date is worked out again. A step cannot run before its job gets there, so it may settle lower than where it was dropped. A work center in an order set by hand keeps it; new jobs slot in by due date.
        </p>
      ) : null}

      {s.outside.length ? (
        <Card title="At vendors" className="mt-4" padded={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-outside>
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-3">
                  <th className="px-4 py-2 font-medium">Job</th>
                  <th className="px-2 py-2 font-medium">Step</th>
                  <th className="px-2 py-2 font-medium">Vendor</th>
                  <th className="px-2 py-2 font-medium">Goes out</th>
                  <th className="px-2 py-2 font-medium">Back</th>
                  <th className="px-4 py-2 font-medium">PO</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {s.outside.map((r) => (
                  <tr key={r.step.opId} data-job={r.job.number}>
                    <td className="px-4 py-2">
                      <Link href={`/work-orders/${r.job.woId}`} className="font-medium text-brand hover:underline">
                        {r.job.number}
                      </Link>{" "}
                      <span className="text-ink-2">
                        {r.job.sku} × {fmtQty(r.job.qty)}
                      </span>
                    </td>
                    <td className="px-2 py-2">{r.step.name}</td>
                    <td className="px-2 py-2">{r.step.vendor}</td>
                    <td className="px-2 py-2">{r.step.out ? <Badge tone="warn">out now</Badge> : dayWords(r.step.startOn, s.today)}</td>
                    <td className={`px-2 py-2 ${r.job.daysLate > 0 ? "font-medium text-bad" : ""}`}>{dayWords(r.step.endOn, s.today)}</td>
                    <td className="px-4 py-2">
                      {r.step.po ? (
                        <Link href={`/purchasing/${r.step.po.id}`} className="text-brand hover:underline">
                          {r.step.po.number}
                        </Link>
                      ) : (
                        <span className="text-ink-3">not sent yet</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      <Card title="Jobs, the first to finish first" className="mt-4" padded={false}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-jobs>
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-3">
                <th className="px-4 py-2 font-medium">Job</th>
                <th className="px-2 py-2 font-medium">For</th>
                <th className="px-2 py-2 font-medium">Now</th>
                <th className="px-2 py-2 font-medium">Done</th>
                <th className="px-2 py-2 font-medium">Can ship</th>
                <th className="px-4 py-2 font-medium">Due</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {s.jobs.map((j) => {
                const now = j.steps[0];
                return (
                  <tr key={j.woId} data-job={j.number}>
                    <td className="px-4 py-2">
                      <Link href={`/work-orders/${j.woId}`} className="font-medium text-brand hover:underline">
                        {j.number}
                      </Link>{" "}
                      <span className="text-ink-2">
                        {j.sku} × {fmtQty(j.qty)}
                      </span>{" "}
                      {j.status === "planned" ? <StatusBadge status="planned" /> : null}
                    </td>
                    <td className="px-2 py-2 text-ink-2">
                      {j.order ? (
                        <Link href={`/orders/${j.order.id}`} className="hover:underline">
                          {j.order.customer}
                        </Link>
                      ) : (
                        "stock"
                      )}
                    </td>
                    <td className="px-2 py-2 text-ink-2">
                      {j.waitsUntil ? (j.waitsFor === "held" ? `held until ${fmtDay(j.waitsUntil)}` : `waits for ${j.waitsFor}`) : now ? (now.vendor ? (now.out ? `at ${now.vendor}` : `next: out to ${now.vendor}`) : `${now.name}${now.status === "in_progress" ? ", running" : ""}`) : "ready to complete"}
                    </td>
                    <td className={`px-2 py-2 ${j.daysLate > 0 ? "font-medium text-bad" : ""}`} data-finish={j.finishOn}>
                      {fmtDay(j.finishOn)}
                    </td>
                    <td className="px-2 py-2" data-ship={j.shipOn}>
                      {fmtDay(j.shipOn)}
                    </td>
                    <td className="px-4 py-2">
                      {j.due ? fmtDay(j.due) : <span className="text-ink-3">no date</span>} {j.daysLate > 0 ? <Badge tone="bad">{late(j.daysLate)}</Badge> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
