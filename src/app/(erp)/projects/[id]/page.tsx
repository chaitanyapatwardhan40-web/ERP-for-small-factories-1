import Link from "@/components/ui/link";
import { uuidOr404 } from "@/lib/ids";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { requireOrg, can } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { attachments, customers, employees, invoices, projectExpenses, projectTasks, projects, quotes, timeEntries } from "@/lib/db/schema";
import { pickCustomers, pickEmployees } from "@/lib/pick";
import { Card, DL, PageHeader, Stat, StatusBadge } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select } from "@/components/ui/fields";
import { ProjectForm } from "@/components/forms/project-form";
import { DeleteCard } from "@/components/forms/delete-card";
import { projectSummary, unbilled } from "@/modules/projects/service";
import {
  addExpenseAction,
  addTaskAction,
  deleteExpenseAction,
  deleteProjectAction,
  deleteTaskAction,
  deleteTimeAction,
  invoiceProjectAction,
  logTimeAction,
  projectStatusAction,
  startTimerAction,
  stopTimerAction,
  toggleTaskAction,
} from "@/modules/projects/actions";
import { fmtDate, fmtDateTime, fmtMoney, fmtQty, today } from "@/lib/money";
import { MarginCard } from "@/components/margin-card";
import { projectMargin } from "@/modules/reports/margin";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [row] = await db
    .select({ p: projects, customer: customers })
    .from(projects)
    .innerJoin(customers, eq(customers.id, projects.customerId))
    .where(and(eq(projects.id, id), eq(projects.orgId, ctx.orgId)));
  if (!row) notFound();
  const { p, customer } = row;
  const margin = await projectMargin(db, ctx.orgId, p.id);
  const [s, u, tasks, time, expenses, invs, emps, customerList, quote] = await Promise.all([
    projectSummary(db, ctx.orgId, p.id),
    unbilled(db, ctx.orgId, p.id),
    db.select().from(projectTasks).where(eq(projectTasks.projectId, p.id)).orderBy(asc(projectTasks.seq)),
    db
      .select({ t: timeEntries, employeeName: employees.name })
      .from(timeEntries)
      .innerJoin(employees, eq(employees.id, timeEntries.employeeId))
      .where(eq(timeEntries.projectId, p.id))
      .orderBy(desc(timeEntries.workDate), desc(timeEntries.createdAt))
      .limit(60),
    db.select().from(projectExpenses).where(eq(projectExpenses.projectId, p.id)).orderBy(desc(projectExpenses.expenseDate)),
    db.select().from(invoices).where(and(eq(invoices.orgId, ctx.orgId), eq(invoices.projectId, p.id))).orderBy(desc(invoices.issueDate)),
    pickEmployees(db, ctx.orgId),
    pickCustomers(db, ctx.orgId),
    p.quoteId ? db.select({ id: quotes.id, number: quotes.number }).from(quotes).where(eq(quotes.id, p.quoteId)).then((r) => r[0]) : Promise.resolve(undefined),
  ]);
  // Receipts photographed on a phone (/go) are kept with their expense.
  const receipts = expenses.length
    ? await db
        .select({ id: attachments.id, entityId: attachments.entityId })
        .from(attachments)
        .where(and(eq(attachments.orgId, ctx.orgId), eq(attachments.entityType, "project-expense"), inArray(attachments.entityId, expenses.map((e) => e.id))))
    : [];
  const open = !["complete", "cancelled"].includes(p.status);
  const me = emps.find((e) => e.name === ctx.session.user.name) ?? emps[0];
  const doneTasks = tasks.filter((t) => t.done).length;
  const late = p.dueDate && p.dueDate < today() && open;
  const canBill = can(ctx.role, "books.edit");
  const canEdit = can(ctx.role, "projects.edit");
  // Money and hours each against their own budget; a fixed-price job can be inside one and over the other.
  const bars = [
    s.budgetUsedPct !== null ? { label: p.billing === "fixed" ? `Cost against the price: ${fmtMoney(s.cost)} of ${fmtMoney(p.budgetAmount)}` : `Budget used: ${fmtMoney(s.billed + s.unbilled)} of ${fmtMoney(p.budgetAmount)}`, pct: s.budgetUsedPct } : null,
    s.hoursUsedPct !== null ? { label: `Hours used: ${fmtQty(s.hours)} of ${fmtQty(p.budgetHours)}`, pct: s.hoursUsedPct } : null,
  ].filter((b): b is { label: string; pct: number } => b !== null);
  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {p.number} <span className="font-normal text-ink-2">{p.name}</span>
          </span>
        }
        description={
          <span className="flex items-center gap-2">
            <StatusBadge status={p.status} />
            <span>
              {customer.name} · {p.billing === "fixed" ? `fixed price ${fmtMoney(p.budgetAmount)}` : "time & materials"}
              {p.dueDate ? <span className={late ? " text-bad" : ""}> · due {fmtDate(p.dueDate)}</span> : null}
            </span>
          </span>
        }
        crumbs={[{ href: "/projects", label: "Projects" }]}
        actions={
          canEdit ? (
            <>
              {p.status === "planned" || p.status === "on_hold" ? (
                <form action={projectStatusAction}>
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="status" value="active" />
                  <Button type="submit">{p.status === "planned" ? "Start" : "Resume"}</Button>
                </form>
              ) : null}
              {p.status === "active" ? (
                <>
                  <form action={projectStatusAction}>
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="status" value="on_hold" />
                    <Button type="submit" variant="secondary">
                      Put on hold
                    </Button>
                  </form>
                  <form action={projectStatusAction}>
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="status" value="complete" />
                    <Button type="submit">Mark complete</Button>
                  </form>
                </>
              ) : null}
              {!open ? (
                <form action={projectStatusAction}>
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="status" value="active" />
                  <Button type="submit" variant="secondary">
                    Reopen
                  </Button>
                </form>
              ) : null}
            </>
          ) : null
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Hours" value={fmtQty(s.hours)} hint={Number(p.budgetHours) > 0 ? `of ${fmtQty(p.budgetHours)} budgeted` : `${fmtQty(s.billableHours)} billable`} tone={(s.hoursUsedPct ?? 0) > 100 ? "bad" : undefined} />
        <Stat label="Cost so far" value={fmtMoney(s.cost)} hint={`${fmtMoney(s.laborCost)} labor · ${fmtMoney(s.expenseCost)} expenses`} />
        <Stat label="Billed" value={fmtMoney(s.billed)} hint={`${invs.filter((i) => i.status !== "void").length} invoice${invs.length === 1 ? "" : "s"}`} />
        <Stat label={p.billing === "fixed" ? "Left to bill" : "Unbilled"} value={fmtMoney(s.unbilled)} hint={p.billing === "fixed" ? "of the fixed price" : `${fmtQty(u.hours)} h and ${u.expenses.length} expense${u.expenses.length === 1 ? "" : "s"}`} tone={p.billing === "tm" && s.unbilled > 0 ? "warn" : undefined} />
        <Stat label="Margin" value={fmtMoney(s.margin)} hint={s.marginPct !== null ? `${s.marginPct.toFixed(0)}% of ${p.billing !== "fixed" ? "billed + unbilled" : open && Number(p.budgetHours) > 0 ? `${fmtMoney(s.earned)} earned so far` : "billed"}` : "nothing earned yet"} tone={s.margin < 0 ? "bad" : s.margin > 0 ? "good" : undefined} />
      </div>
      {bars.length ? (
        <div className={`mb-4 grid gap-x-6 gap-y-3 ${bars.length > 1 ? "md:grid-cols-2" : ""}`}>
          {bars.map((b) => (
            <div key={b.label}>
              <div className="mb-1 flex justify-between text-xs text-ink-3">
                <span>{b.label}</span>
                <span className={b.pct > 100 ? "font-medium text-bad" : ""}>{b.pct.toFixed(0)}%</span>
              </div>
              <div className="h-1.5 w-full rounded bg-white">
                <div className={`h-1.5 rounded ${b.pct > 100 ? "bg-bad" : b.pct > 85 ? "bg-warn" : "bg-brand"}`} style={{ width: `${Math.min(100, b.pct)}%` }} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title={`Time${time.length ? ` · ${fmtQty(s.hours)} h` : ""}`} padded={false}>
            {open ? (
              <div className="border-b border-line p-4">
                <ActionForm action={logTimeAction} className="grid grid-cols-2 items-end gap-2 md:grid-cols-6">
                  <input type="hidden" name="projectId" value={p.id} />
                  <input type="hidden" name="billablePresent" value="1" />
                  <div className="md:col-span-2">
                    <span className="mb-1 block text-xs text-ink-2">Who</span>
                    <Select name="employeeId" defaultValue={me?.id ?? ""} required>
                      {emps.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Date</span>
                    <Input name="workDate" type="date" defaultValue={today()} required />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Hours</span>
                    <Input name="hours" type="number" step="0.25" min="0.25" max="24" required />
                  </div>
                  <div className="md:col-span-2">
                    <span className="mb-1 block text-xs text-ink-2">Task</span>
                    <Select name="taskId" defaultValue="">
                      <option value="">No task</option>
                      {tasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="col-span-2 md:col-span-4">
                    <Input name="notes" placeholder="What was done (shows on your records, not the invoice)" />
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="billable" defaultChecked /> Billable
                  </label>
                  <SubmitButton variant="secondary">Log time</SubmitButton>
                </ActionForm>
                {me ? (
                  <ActionForm action={startTimerAction} className="mt-2">
                    <input type="hidden" name="projectId" value={p.id} />
                    <input type="hidden" name="employeeId" value={me.id} />
                    <input type="hidden" name="returnTo" value={`/projects/${p.id}`} />
                    <SubmitButton variant="ghost" size="sm">
                      Start a timer for {me.name}
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
            ) : null}
            {time.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Who</th>
                    <th>Notes</th>
                    <th className="num">Hours</th>
                    <th className="num">Rate</th>
                    <th className="num">Amount</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {time.map(({ t, employeeName }) => {
                    const running = t.startedAt && !t.endedAt;
                    return (
                      <tr key={t.id}>
                        <td>{fmtDate(t.workDate)}</td>
                        <td>{employeeName}</td>
                        <td className="text-ink-2">
                          {tasks.find((x) => x.id === t.taskId)?.name ? <span className="mr-1 rounded bg-paper px-1 text-xs">{tasks.find((x) => x.id === t.taskId)?.name}</span> : null}
                          {t.notes}
                        </td>
                        <td className="num">{running ? <span className="text-warn">running</span> : fmtQty(t.hours)}</td>
                        <td className="num">{t.billable ? fmtMoney(t.billRate) : <span className="text-ink-3">non-billable</span>}</td>
                        <td className="num">{t.billable ? fmtMoney(Number(t.hours) * Number(t.billRate)) : "—"}</td>
                        <td className="whitespace-nowrap text-right text-xs">
                          {running ? (
                            <form action={stopTimerAction}>
                              <input type="hidden" name="id" value={t.id} />
                              <input type="hidden" name="returnTo" value={`/projects/${p.id}`} />
                              <button type="submit" className="text-brand hover:underline">
                                Stop
                              </button>
                            </form>
                          ) : t.billed ? (
                            <span className="text-good">billed</span>
                          ) : (
                            <form action={deleteTimeAction}>
                              <input type="hidden" name="id" value={t.id} />
                              <input type="hidden" name="returnTo" value={`/projects/${p.id}`} />
                              <button type="submit" className="text-ink-3 hover:text-bad">
                                Remove
                              </button>
                            </form>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">No time yet.</p>
            )}
          </Card>
          <Card title={`Expenses${expenses.length ? ` · ${fmtMoney(s.expenseCost)}` : ""}`} padded={false}>
            {open ? (
              <div className="border-b border-line p-4">
                <ActionForm action={addExpenseAction} className="grid grid-cols-2 items-end gap-2 md:grid-cols-6">
                  <input type="hidden" name="projectId" value={p.id} />
                  <input type="hidden" name="billablePresent" value="1" />
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Date</span>
                    <Input name="expenseDate" type="date" defaultValue={today()} required />
                  </div>
                  <div className="md:col-span-2">
                    <span className="mb-1 block text-xs text-ink-2">What</span>
                    <Input name="description" required placeholder="Materials, permit, mileage, subcontractor" />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Amount</span>
                    <Input name="amount" type="number" step="0.01" min="0.01" required />
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="billable" defaultChecked /> Billable
                  </label>
                  <SubmitButton variant="secondary">Add</SubmitButton>
                </ActionForm>
                <p className="mt-2 text-xs text-ink-3">
                  This puts the cost on the project{Number(p.expenseMarkupPct) > 0 ? ` and bills it on with ${Number(p.expenseMarkupPct)}% markup` : ""}. Enter the vendor bill or bank line in the books as usual.
                </p>
              </div>
            ) : null}
            {expenses.length ? (
              <table className="data">
                <tbody>
                  {expenses.map((e) => (
                    <tr key={e.id}>
                      <td>{fmtDate(e.expenseDate)}</td>
                      <td>
                        {e.description}
                        {receipts
                          .filter((r) => r.entityId === e.id)
                          .map((r) => (
                            <a key={r.id} href={`/api/files/${r.id}`} target="_blank" rel="noreferrer" className="ml-2 text-xs text-brand hover:underline">
                              receipt
                            </a>
                          ))}
                        {e.notes ? <div className="text-xs text-ink-3">{e.notes}</div> : null}
                      </td>
                      <td className="num">{fmtMoney(e.amount)}</td>
                      <td className="text-right text-xs">
                        {!e.billable ? (
                          <span className="text-ink-3">non-billable</span>
                        ) : e.billed ? (
                          <span className="text-good">billed</span>
                        ) : canEdit ? (
                          <form action={deleteExpenseAction}>
                            <input type="hidden" name="id" value={e.id} />
                            <button type="submit" className="text-ink-3 hover:text-bad">
                              Remove
                            </button>
                          </form>
                        ) : (
                          <span className="text-warn">unbilled</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">No expenses yet.</p>
            )}
          </Card>
          <MarginCard m={margin} note={p.billing === "fixed" ? "Price is the fixed price. Estimated cost is the quote's cost build-up where the project came from one, else the budgeted hours at the cost rate logged so far. Actual is the hours logged at cost plus expenses." : "Price is what is billed plus what is waiting to be billed. Estimated cost is the quote's cost build-up where the project came from one, else the budgeted hours at the cost rate logged so far."} />
          {canEdit ? (
            <Card title="Details">
              <ProjectForm customers={customerList} project={{ ...p, hourlyRate: Number(p.hourlyRate), budgetAmount: Number(p.budgetAmount), budgetHours: Number(p.budgetHours), expenseMarkupPct: Number(p.expenseMarkupPct) }} />
            </Card>
          ) : null}
        </div>
        <div className="space-y-4">
          {canBill && open ? (
            <Card title={p.billing === "fixed" ? "Bill progress" : "Invoice what is unbilled"}>
              <ActionForm action={invoiceProjectAction} className="space-y-2">
                <input type="hidden" name="projectId" value={p.id} />
                {p.billing === "fixed" ? (
                  <>
                    <Input name="amount" type="number" step="0.01" min="0.01" placeholder={`Amount (left: ${fmtMoney(s.unbilled)})`} required />
                    <Input name="description" placeholder="Deposit, 50% at rough-in, final…" />
                  </>
                ) : (
                  <>
                    <p className="text-sm text-ink-2">
                      {fmtQty(u.hours)} h ({fmtMoney(u.timeAmount)}) and {u.expenses.length} expense{u.expenses.length === 1 ? "" : "s"} ({fmtMoney(u.expenseAmount)}) are ready: <span className="font-medium text-ink">{fmtMoney(u.total)}</span>
                    </p>
                    <div>
                      <span className="mb-1 block text-xs text-ink-2">Through</span>
                      <Input name="through" type="date" defaultValue={today()} />
                    </div>
                  </>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Invoice date</span>
                    <Input name="issueDate" type="date" defaultValue={today()} required />
                  </div>
                  <div>
                    <span className="mb-1 block text-xs text-ink-2">Tax %</span>
                    <Input name="taxRatePct" type="number" step="0.01" min="0" defaultValue={0} />
                  </div>
                </div>
                <SubmitButton className="w-full">{p.billing === "fixed" ? "Create invoice" : `Invoice ${fmtMoney(u.total)}`}</SubmitButton>
              </ActionForm>
            </Card>
          ) : null}
          <Card title="Invoices" padded={false}>
            {invs.length ? (
              <table className="data">
                <tbody>
                  {invs.map((i) => (
                    <tr key={i.id}>
                      <td>
                        <Link href={`/invoices/${i.id}`} className="font-medium text-brand hover:underline">
                          {i.number}
                        </Link>
                        <div className="text-xs text-ink-3">{fmtDate(i.issueDate)}</div>
                      </td>
                      <td className="num">{fmtMoney(i.total)}</td>
                      <td>
                        <StatusBadge status={i.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">Nothing invoiced yet.</p>
            )}
          </Card>
          <Card title={`Tasks${tasks.length ? ` · ${doneTasks}/${tasks.length}` : ""}`}>
            <ul className="space-y-1.5">
              {tasks.map((t) => (
                <li key={t.id} className="flex items-start gap-2 text-sm">
                  <form action={toggleTaskAction}>
                    <input type="hidden" name="id" value={t.id} />
                    <button type="submit" aria-label={t.done ? "Mark not done" : "Mark done"} className={`mt-0.5 flex h-4 w-4 items-center justify-center rounded border text-[10px] ${t.done ? "border-brand bg-brand text-white" : "border-line bg-white"}`}>
                      {t.done ? "✓" : ""}
                    </button>
                  </form>
                  <span className={`flex-1 ${t.done ? "text-ink-3 line-through" : ""}`}>
                    {t.name}
                    {Number(t.estimatedHours) > 0 ? <span className="text-xs text-ink-3"> · {fmtQty(t.estimatedHours)} h est.</span> : null}
                  </span>
                  {canEdit ? (
                    <form action={deleteTaskAction}>
                      <input type="hidden" name="id" value={t.id} />
                      <button type="submit" className="text-xs text-ink-3 hover:text-bad" aria-label="Remove task">
                        ×
                      </button>
                    </form>
                  ) : null}
                </li>
              ))}
              {!tasks.length ? <li className="text-sm text-ink-3">No tasks.</li> : null}
            </ul>
            {canEdit && open ? (
              <ActionForm action={addTaskAction} className="mt-3 flex gap-2">
                <input type="hidden" name="projectId" value={p.id} />
                <Input name="name" placeholder="Add a task" required />
                <Input name="estimatedHours" type="number" step="0.5" min="0" placeholder="h" className="w-16" />
                <SubmitButton variant="secondary">Add</SubmitButton>
              </ActionForm>
            ) : null}
          </Card>
          <Card title="Summary">
            <DL
              rows={[
                ["Customer", <Link key="c" href={`/customers/${customer.id}`} className="text-brand hover:underline">{customer.name}</Link>],
                ["Customer PO", p.customerPo],
                ["Quote", quote ? <Link key="q" href={`/quotes/${quote.id}`} className="text-brand hover:underline">{quote.number}</Link> : null],
                ["Bill rate", Number(p.hourlyRate) > 0 ? `${fmtMoney(p.hourlyRate)} / h` : "each person's own"],
                ["Expense markup", Number(p.expenseMarkupPct) > 0 ? `${Number(p.expenseMarkupPct)}%` : null],
                [p.status === "planned" ? "Starts" : "Started", fmtDate(p.startDate)],
                ["Completed", p.completedAt ? fmtDateTime(p.completedAt) : null],
                ["Notes", p.notes],
              ]}
            />
          </Card>
          {canEdit && !time.length && !expenses.length && !invs.length ? <DeleteCard action={deleteProjectAction} id={p.id} label={p.number} /> : null}
        </div>
      </div>
    </>
  );
}
