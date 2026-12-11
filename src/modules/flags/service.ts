import { and, asc, eq, gt, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  customerPaymentApplications,
  customerPayments,
  customers,
  flagDismissals,
  inventoryTransactions,
  invoices,
  items,
  orgs,
  projectTasks,
  projects,
  purchaseOrderLines,
  purchaseOrders,
  receipts,
  salesOrderLines,
  timeEntries,
  vendorItems,
  vendors,
  workCenters,
  workOrderOperations,
  workOrders,
} from "@/lib/db/schema";
import { modesOf, type Modes } from "@/lib/modes";
import { addDays, fmtDate, fmtDay, fmtMoney, fmtQty, round2, today } from "@/lib/money";
import { audit } from "@/lib/audit";
import { workOrderMargin } from "@/modules/reports/margin";
import { shortageReport } from "@/modules/purchasing/service";
import { jobWords, loadSchedule } from "@/modules/schedule/service";

/**
 * Worth a look: what is likely to go wrong, from rules over what is already
 * recorded, each with the numbers it rests on. Nothing here changes a record;
 * a flag points at one. A person can put a flag aside for a while, and it
 * comes back if it still holds.
 */
export type FlagKind = "po_late" | "job_cost" | "job_late" | "slow_payer" | "going_short";
export type Flag = {
  /** The same for the same thing each day, so a flag put aside stays aside. */
  key: string;
  kind: FlagKind;
  title: string;
  /** What it rests on, in numbers. */
  evidence: string;
  href: string;
  /** Money at stake, to put the biggest first. */
  at: number;
};

export const FLAG_WORDS: Record<FlagKind, string> = {
  po_late: "A PO likely to be late",
  job_cost: "A job running over",
  job_late: "A job that will miss its date",
  slow_payer: "A customer paying more slowly",
  going_short: "A part about to run out",
};

const days = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
const plural = (n: number, one: string, many = `${one}s`) => `${fmtQty(n)} ${n === 1 ? one : many}`;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
/** Hours: whole from a hundred up, else to the tenth. */
const hrs = (n: number) => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString("en-US");
/** A quantity as people say it: whole when it is whole, else one or two decimals, with its unit. */
const qty = (n: number, uom?: string | null) => {
  const v = Math.abs(n) >= 1 || Number.isInteger(n) ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
  const u = !uom || uom === "ea" ? "" : v === 1 || uom.length <= 3 || /[^a-z]/i.test(uom) ? uom : /(s|x|ch|sh)$/i.test(uom) ? `${uom}es` : `${uom}s`;
  return `${v.toLocaleString("en-US")}${u ? ` ${u}` : ""}`;
};

// --- A PO likely to be late, from the vendor's last deliveries ---------------------------------------

/** How many of a vendor's recent POs came late, and by how much: the first delivery against the expected date. */
async function vendorHistory(db: DbOrTx, orgId: string, asOf: string) {
  const rows = await db
    .select({
      vendorId: purchaseOrders.vendorId,
      poId: purchaseOrders.id,
      expected: purchaseOrders.expectedDate,
      first: sql<string>`min(${receipts.receivedAt})::date::text`,
    })
    .from(receipts)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, receipts.poId))
    .where(and(eq(receipts.orgId, orgId), isNotNull(purchaseOrders.expectedDate), gte(receipts.receivedAt, new Date(`${addDays(asOf, -365)}T00:00:00Z`))))
    .groupBy(purchaseOrders.vendorId, purchaseOrders.id, purchaseOrders.expectedDate);
  const out = new Map<string, number[]>();
  for (const r of rows.sort((a, b) => (a.first < b.first ? 1 : -1))) {
    const list = out.get(r.vendorId) ?? [];
    if (list.length < 8) list.push(days(r.expected!, r.first));
    out.set(r.vendorId, list);
  }
  return out;
}

async function poLate(db: DbOrTx, orgId: string, asOf: string): Promise<Flag[]> {
  const history = await vendorHistory(db, orgId, asOf);
  const open = await db
    .select({
      po: purchaseOrders,
      vendorName: vendors.name,
      value: sql<number>`coalesce(sum((${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived} - ${purchaseOrderLines.qtyCancelled}) * ${purchaseOrderLines.unitCost}), 0)`.mapWith(Number),
      openQty: sql<number>`coalesce(sum(${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived} - ${purchaseOrderLines.qtyCancelled}), 0)`.mapWith(Number),
    })
    .from(purchaseOrders)
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .innerJoin(purchaseOrderLines, and(eq(purchaseOrderLines.poId, purchaseOrders.id), eq(purchaseOrderLines.lineType, "item")))
    .where(and(eq(purchaseOrders.orgId, orgId), inArray(purchaseOrders.status, ["sent", "confirmed", "partially_received"]), gte(purchaseOrders.expectedDate, asOf), lte(purchaseOrders.expectedDate, addDays(asOf, 30))))
    .groupBy(purchaseOrders.id, vendors.name);
  const out: Flag[] = [];
  for (const o of open) {
    if (o.openQty <= 0) continue;
    const h = history.get(o.po.vendorId) ?? [];
    const late = h.filter((d) => d >= 2);
    const mean = avg(h);
    // Three deliveries or more, half of them late, and late on average.
    if (h.length < 3 || late.length / h.length < 0.5 || mean < 2) continue;
    const by = Math.round(avg(late));
    out.push({
      key: `po_late:${o.po.id}`,
      kind: "po_late",
      title: `${o.po.number} from ${o.vendorName} is likely to be late`,
      evidence: `${o.vendorName} delivered ${late.length === h.length ? `all of its last ${h.length} orders` : `${late.length} of its last ${h.length} orders`} late, by ${plural(by, "day")} on average. ${o.po.number} is due ${fmtDate(o.po.expectedDate)}: plan for about ${fmtDate(addDays(o.po.expectedDate!, by))}.`,
      href: `/purchasing/${o.po.id}`,
      at: round2(o.value),
    });
  }
  return out;
}

// --- A job running over: hours past the plan on the steps done so far -------------------------------

async function jobCost(db: DbOrTx, orgId: string, modes: Modes): Promise<Flag[]> {
  const out: Flag[] = [];
  if (modes.make) {
    const ops = await db
      .select({ op: workOrderOperations, rate: workCenters.hourlyRate, wo: workOrders, sku: items.sku })
      .from(workOrderOperations)
      .innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId))
      .innerJoin(items, eq(items.id, workOrders.itemId))
      .leftJoin(workCenters, eq(workCenters.id, workOrderOperations.workCenterId))
      .where(and(eq(workOrderOperations.orgId, orgId), inArray(workOrders.status, ["released", "in_progress"])))
      .orderBy(asc(workOrderOperations.seq));
    const byWo = new Map<string, typeof ops>();
    for (const r of ops) byWo.set(r.wo.id, [...(byWo.get(r.wo.id) ?? []), r]);
    for (const [woId, list] of byWo) {
      const planned = (r: (typeof list)[number]) => Number(r.op.plannedSetupHours) + Number(r.op.plannedRunHours);
      const done = list.filter((r) => r.op.status === "complete");
      // A step still running counts once it is already past its own plan.
      const running = list.filter((r) => r.op.status === "in_progress" && Number(r.op.actualHours) > planned(r));
      const counted = [...done, ...running];
      if (!counted.length) continue;
      const plan = counted.reduce((n, r) => n + planned(r), 0);
      const used = counted.reduce((n, r) => n + Number(r.op.actualHours), 0);
      const over = used - plan;
      if (over < 0.5 || over < plan * 0.2) continue;
      const overCost = counted.reduce((n, r) => n + Math.max(0, Number(r.op.actualHours) - planned(r)) * Number(r.rate ?? 0), 0);
      const m = await workOrderMargin(db, orgId, woId);
      const materialOver = m.actual ? Math.max(0, m.actual.material - m.estimate.material) : 0;
      const extra = round2(overCost + materialOver);
      if (extra < Math.max(50, m.estimate.total * 0.02)) continue;
      const projected = round2(m.estimate.total + extra);
      const pct = m.estimate.total > 0 ? Math.round((extra / m.estimate.total) * 100) : 0;
      const marginNow = m.price > 0 ? Math.round(((m.price - m.estimate.total) / m.price) * 100) : null;
      const marginThen = m.price > 0 ? Math.round(((m.price - projected) / m.price) * 100) : null;
      // The steps not started yet, if they run over the same way.
      const rest = list.filter((r) => r.op.status === "pending" || (r.op.status === "in_progress" && !running.includes(r)));
      const ratio = used / plan;
      const more = round2(rest.reduce((n, r) => n + planned(r) * (ratio - 1) * Number(r.rate ?? 0), 0));
      const wo = list[0].wo;
      const steps = done.length ? `${plural(done.length, "step")} done in ${hrs(done.reduce((n, r) => n + Number(r.op.actualHours), 0))} h against ${hrs(done.reduce((n, r) => n + planned(r), 0))} h planned` : "";
      const still = running.map((r) => `${r.op.name} is at ${hrs(Number(r.op.actualHours))} h of ${hrs(planned(r))} planned and not finished`);
      out.push({
        key: `job_cost:${woId}`,
        kind: "job_cost",
        title: `${wo.number} (${list[0].sku}) is running over its hours`,
        evidence: `${[steps, ...still].filter(Boolean).join("; ")}${materialOver >= 1 ? `; material is ${fmtMoney(materialOver)} over the bill of materials` : ""}. That is about ${fmtMoney(extra)} over so far: the job now comes to ${fmtMoney(projected)} against ${fmtMoney(m.estimate.total)} estimated (+${pct}%)${marginNow !== null && marginThen !== null ? `, a margin of ${marginThen}% instead of ${marginNow}%` : ""}.${more >= 1 ? ` If the ${plural(rest.length, "step")} left run over the same way, about ${fmtMoney(more)} more.` : ""}`,
        href: `/work-orders/${woId}`,
        at: extra,
      });
    }
  }
  if (modes.serve) {
    const tasks = await db
      .select({
        task: projectTasks,
        project: projects,
        hours: sql<number>`coalesce((select sum(${timeEntries.hours}) from ${timeEntries} where ${timeEntries.taskId} = ${projectTasks.id}), 0)`.mapWith(Number),
        cost: sql<number>`coalesce((select sum(${timeEntries.hours} * ${timeEntries.costRate}) from ${timeEntries} where ${timeEntries.taskId} = ${projectTasks.id}), 0)`.mapWith(Number),
      })
      .from(projectTasks)
      .innerJoin(projects, eq(projects.id, projectTasks.projectId))
      .where(and(eq(projectTasks.orgId, orgId), eq(projects.status, "active"), gt(projectTasks.estimatedHours, 0)));
    const byProject = new Map<string, typeof tasks>();
    for (const r of tasks) byProject.set(r.project.id, [...(byProject.get(r.project.id) ?? []), r]);
    out.push(...(await projectBurn(db, orgId, new Set(byProject.keys()))));
    // Everything logged on each project, on a task or not.
    const totals = byProject.size
      ? await db
          .select({ projectId: timeEntries.projectId, hours: sql<number>`coalesce(sum(${timeEntries.hours}), 0)`.mapWith(Number) })
          .from(timeEntries)
          .where(and(eq(timeEntries.orgId, orgId), inArray(timeEntries.projectId, [...byProject.keys()])))
          .groupBy(timeEntries.projectId)
      : [];
    for (const [projectId, list] of byProject) {
      const p = list[0].project;
      const done = list.filter((r) => r.task.done);
      const running = list.filter((r) => !r.task.done && r.hours > Number(r.task.estimatedHours));
      const counted = [...done, ...running];
      if (!counted.length) continue;
      const plan = counted.reduce((n, r) => n + Number(r.task.estimatedHours), 0);
      const used = counted.reduce((n, r) => n + r.hours, 0);
      const over = used - plan;
      if (over < 2 || over < plan * 0.2) continue;
      const budget = Number(p.budgetHours) || list.reduce((n, r) => n + Number(r.task.estimatedHours), 0);
      // Where it ends up if the tasks still open take what they were estimated at.
      const logged = totals.find((t) => t.projectId === projectId)?.hours ?? used;
      const left = list.filter((r) => !r.task.done).reduce((n, r) => n + Math.max(0, Number(r.task.estimatedHours) - r.hours), 0);
      const projected = round2(logged + left);
      const past = round2(projected - budget);
      const costRate = used > 0 ? counted.reduce((n, r) => n + r.cost, 0) / used : 0;
      const steps = done.length ? `${plural(done.length, "finished task")} took ${hrs(done.reduce((n, r) => n + r.hours, 0))} h against ${hrs(done.reduce((n, r) => n + Number(r.task.estimatedHours), 0))} h estimated` : "";
      const still = running.map((r) => `${r.task.name} is at ${hrs(r.hours)} h of ${hrs(Number(r.task.estimatedHours))} estimated`);
      const against = `${hrs(budget)} h ${Number(p.budgetHours) ? "budgeted" : "in its tasks"}`;
      out.push({
        key: `job_cost:${projectId}`,
        kind: "job_cost",
        title: `${p.number} ${p.name} is running over its hours`,
        evidence: `${[steps, ...still].filter(Boolean).join("; ")}. With the tasks left taking what they were estimated at, it comes to about ${hrs(projected)} h ${
          past > 0 ? `against the ${against} (+${Math.round((past / budget) * 100)}%)${p.billing === "fixed" ? `, about ${fmtMoney(round2(past * costRate))} more cost on a fixed price` : ", billed by the hour: worth a word with the customer before the budget runs out"}` : `, still inside the ${against}`
        }.`,
        href: `/projects/${projectId}`,
        at: round2(Math.max(over, past) * (costRate || Number(p.hourlyRate) || 0)),
      });
    }
  }
  return out;
}

/** Projects with no task estimates: the share of the budget's hours used against the share of tasks ticked off. */
async function projectBurn(db: DbOrTx, orgId: string, estimated: Set<string>): Promise<Flag[]> {
  // Spelled out: in a select from one table the column names go unqualified, and "id" would mean the inner table's.
  const pid = sql.raw(`"projects"."id"`);
  const rows = await db
    .select({
      project: projects,
      tasks: sql<number>`(select count(*) from project_tasks t where t.project_id = ${pid})`.mapWith(Number),
      done: sql<number>`(select count(*) from project_tasks t where t.project_id = ${pid} and t.done)`.mapWith(Number),
      hours: sql<number>`coalesce((select sum(e.hours) from time_entries e where e.project_id = ${pid}), 0)`.mapWith(Number),
      cost: sql<number>`coalesce((select sum(e.hours * e.cost_rate) from time_entries e where e.project_id = ${pid}), 0)`.mapWith(Number),
    })
    .from(projects)
    .where(and(eq(projects.orgId, orgId), eq(projects.status, "active"), gt(projects.budgetHours, 0)));
  const out: Flag[] = [];
  for (const r of rows) {
    // Only where tasks are being ticked off: with none done there is no telling how far along it is.
    if (estimated.has(r.project.id) || r.tasks < 2 || r.done < 1) continue;
    const budget = Number(r.project.budgetHours);
    const burn = r.hours / budget;
    const progress = r.done / r.tasks;
    if (burn < 0.6 || burn - progress < 0.3) continue;
    const rate = r.hours > 0 ? r.cost / r.hours : 0;
    out.push({
      key: `job_cost:${r.project.id}`,
      kind: "job_cost",
      title: `${r.project.number} ${r.project.name} is using its hours faster than its tasks get done`,
      evidence: `${hrs(r.hours)} h of the ${hrs(budget)} h budget used (${Math.round(burn * 100)}%), with ${r.done} of ${r.tasks} tasks done.${r.project.billing === "fixed" ? " It is a fixed price: hours past the budget come out of the margin." : " It is billed by the hour: worth a word with the customer before the budget runs out."}`,
      href: `/projects/${r.project.id}`,
      at: round2((burn - progress) * budget * rate),
    });
  }
  return out;
}

// --- A job that will miss its date: the schedule puts its last step after the day it is due ----------

async function jobLate(db: DbOrTx, orgId: string, asOf: string): Promise<Flag[]> {
  const plan = await loadSchedule(db, orgId, { today: asOf });
  const late = plan.jobs.filter((j) => j.daysLate > 0 && j.due);
  if (!late.length) return [];
  // What each is worth to the customer waiting for it: the order line it is for.
  const lineIds = late.map((j) => j.order?.lineId).filter((x): x is string => !!x);
  const values = lineIds.length
    ? await db
        .select({ id: salesOrderLines.id, value: sql<number>`(${salesOrderLines.qty} - ${salesOrderLines.qtyShipped} - ${salesOrderLines.qtyCancelled}) * ${salesOrderLines.unitPrice} * (1 - ${salesOrderLines.discountPct} / 100.0)`.mapWith(Number) })
        .from(salesOrderLines)
        .where(and(eq(salesOrderLines.orgId, orgId), inArray(salesOrderLines.id, lineIds)))
    : [];
  const worth = new Map(values.map((v) => [v.id, v.value]));
  const out = late.map((j) => ({
    key: `job_late:${j.woId}`,
    kind: "job_late" as const,
    title: `${j.number} (${j.sku}) will be ${plural(j.daysLate, "day")} late`,
    evidence: `Due ${fmtDay(j.due)}${j.order ? ` for ${j.order.customer}` : ", for stock"}; as scheduled it is done ${fmtDay(j.finishOn)}. What is left: ${jobWords(j)}.`,
    href: `/work-orders/${j.woId}`,
    at: round2(j.order ? (worth.get(j.order.lineId) ?? 0) : 0),
  }));
  // The three with the most at stake: the schedule lists every one.
  return out.sort((a, b) => b.at - a.at || a.title.localeCompare(b.title)).slice(0, 3);
}

// --- A customer paying more slowly than they used to ----------------------------------------------------

async function slowPayers(db: DbOrTx, orgId: string, asOf: string): Promise<Flag[]> {
  const paid = await db
    .select({
      id: invoices.id,
      customerId: invoices.customerId,
      issued: invoices.issueDate,
      paidOn: sql<string>`max(${customerPayments.paidAt})::text`,
    })
    .from(invoices)
    .innerJoin(customerPaymentApplications, eq(customerPaymentApplications.invoiceId, invoices.id))
    .innerJoin(customerPayments, eq(customerPayments.id, customerPaymentApplications.paymentId))
    .where(and(eq(invoices.orgId, orgId), eq(invoices.status, "paid"), eq(invoices.kind, "invoice")))
    .groupBy(invoices.id);
  const open = await db
    .select({ inv: invoices, name: customers.name })
    .from(invoices)
    .innerJoin(customers, eq(customers.id, invoices.customerId))
    .where(and(eq(invoices.orgId, orgId), eq(invoices.status, "issued"), eq(invoices.kind, "invoice")));
  const names = new Map(open.map((o) => [o.inv.customerId, o.name]));
  const byCustomer = new Map<string, { issued: string; paidOn: string; took: number }[]>();
  for (const r of paid) byCustomer.set(r.customerId, [...(byCustomer.get(r.customerId) ?? []), { issued: r.issued, paidOn: r.paidOn, took: days(r.issued, r.paidOn) }]);
  const out: Flag[] = [];
  const ids = new Set([...byCustomer.keys(), ...open.map((o) => o.inv.customerId)]);
  const missing = [...ids].filter((id) => !names.has(id));
  if (missing.length) for (const c of await db.select({ id: customers.id, name: customers.name }).from(customers).where(inArray(customers.id, missing))) names.set(c.id, c.name);
  for (const customerId of ids) {
    const history = (byCustomer.get(customerId) ?? []).sort((a, b) => (a.paidOn < b.paidOn ? -1 : 1));
    const recent = history.filter((h) => h.paidOn >= addDays(asOf, -90)).slice(-4);
    const before = history.slice(0, history.length - recent.length).slice(-10);
    if (before.length < 3) continue;
    const usual = Math.round(avg(before.map((h) => h.took)));
    const mine = open.filter((o) => o.inv.customerId === customerId);
    const openAmt = round2(mine.reduce((n, o) => n + Number(o.inv.total) - Number(o.inv.amountPaid), 0));
    const overdueAmt = round2(mine.filter((o) => o.inv.dueDate < asOf).reduce((n, o) => n + Number(o.inv.total) - Number(o.inv.amountPaid), 0));
    const lately = recent.length >= 2 ? Math.round(avg(recent.map((h) => h.took))) : null;
    const slower = lately !== null && lately >= usual + 10 && lately >= usual * 1.3;
    // An invoice still open well past how long they usually take says the same before it is paid.
    const oldest = mine.filter((o) => o.inv.dueDate < asOf).sort((a, b) => (a.inv.issueDate < b.inv.issueDate ? -1 : 1))[0];
    const age = oldest ? days(oldest.inv.issueDate, asOf) : 0;
    const stuck = !!oldest && age >= Math.max(usual * 1.5, usual + 15);
    if (!slower && !stuck) continue;
    const name = names.get(customerId) ?? "A customer";
    const parts = [
      slower ? `Their last ${recent.length} invoices took ${plural(lately!, "day")} to pay on average, against ${usual} before` : `They usually pay in ${plural(usual, "day")}`,
      stuck ? `${oldest!.inv.number} has been open ${plural(age, "day")}` : null,
    ].filter(Boolean);
    out.push({
      key: `slow_payer:${customerId}`,
      kind: "slow_payer",
      title: `${name} is paying more slowly`,
      evidence: `${parts.join("; ")}. ${openAmt > 0 ? `${fmtMoney(openAmt)} is open${overdueAmt > 0 ? `, ${fmtMoney(overdueAmt)} of it past due` : ""}.` : "Nothing is open now."}`,
      href: `/customers/${customerId}`,
      at: openAmt,
    });
  }
  return out;
}

// --- A part about to run out before a new delivery could arrive -------------------------------------

async function goingShort(db: DbOrTx, orgId: string, asOf: string): Promise<Flag[]> {
  const since = new Date(`${addDays(asOf, -28)}T00:00:00Z`);
  const [stock, used, onOrder, preferred] = await Promise.all([
    db
      .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
      .from(inventoryTransactions)
      .where(eq(inventoryTransactions.orgId, orgId))
      .groupBy(inventoryTransactions.itemId),
    db
      .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(-sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
      .from(inventoryTransactions)
      .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.type, ["ship", "issue", "scrap"]), gte(inventoryTransactions.postedAt, since)))
      .groupBy(inventoryTransactions.itemId),
    db
      .select({
        itemId: purchaseOrderLines.itemId,
        number: purchaseOrders.number,
        poId: purchaseOrders.id,
        qty: sql<number>`((${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived} - ${purchaseOrderLines.qtyCancelled}) * ${purchaseOrderLines.stockFactor})`.mapWith(Number),
        date: sql<string | null>`coalesce(${purchaseOrderLines.expectedDate}, ${purchaseOrders.expectedDate})::text`,
      })
      .from(purchaseOrderLines)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
      .where(and(eq(purchaseOrderLines.orgId, orgId), inArray(purchaseOrders.status, ["draft", "sent", "confirmed", "partially_received"]), eq(purchaseOrderLines.lineType, "item"))),
    db
      .select({ itemId: vendorItems.itemId, lead: vendorItems.leadTimeDays, vendorLead: vendors.leadTimeDays, vendorName: vendors.name })
      .from(vendorItems)
      .innerJoin(vendors, eq(vendors.id, vendorItems.vendorId))
      .where(and(eq(vendorItems.orgId, orgId), eq(vendorItems.preferred, true))),
  ]);
  const usage = new Map(used.map((u) => [u.itemId, u.qty]));
  // What is already on the buy list (under its reorder point, or short for open orders) is shown there.
  const listed = new Set((await shortageReport(db, orgId)).map((s) => s.itemId));
  const ids = [...usage.entries()].filter(([id, q]) => q > 0 && !listed.has(id)).map(([id]) => id);
  if (!ids.length) return [];
  const list = await db
    .select({ it: items, vendorLead: vendors.leadTimeDays, vendorName: vendors.name })
    .from(items)
    .leftJoin(vendors, eq(vendors.id, items.preferredVendorId))
    .where(and(eq(items.orgId, orgId), eq(items.status, "active"), inArray(items.type, ["buy"]), inArray(items.id, ids)));
  const out: Flag[] = [];
  const soon = new Map<string, number>();
  for (const { it, vendorLead, vendorName } of list) {
    const rate = (usage.get(it.id) ?? 0) / 28;
    if (rate <= 0) continue;
    const onHand = Math.max(0, stock.find((s) => s.itemId === it.id)?.qty ?? 0);
    const pref = preferred.find((p) => p.itemId === it.id);
    const lead = pref?.lead ?? (it.leadTimeDays || pref?.vendorLead || vendorLead || 14);
    const from = pref?.vendorName ?? vendorName;
    const cover = onHand / rate;
    if (cover >= lead) continue;
    // A delivery due before the shelf is empty buys time; one due after it does not.
    const runOut = addDays(asOf, Math.floor(cover));
    const pos = onOrder.filter((o) => o.itemId === it.id && o.qty > 0).sort((a, b) => ((a.date ?? "9999") < (b.date ?? "9999") ? -1 : 1));
    const inTime = pos.filter((o) => o.date && o.date <= runOut).reduce((n, o) => n + o.qty, 0);
    if ((onHand + inTime) / rate >= lead) continue;
    const next = pos[0];
    const coming = next
      ? next.date
        ? next.date > runOut
          ? `${next.number} brings ${qty(next.qty, it.uom)} on ${fmtDate(next.date)}, ${onHand <= 0 ? `in ${plural(days(asOf, next.date), "day")}` : `${plural(days(runOut, next.date), "day")} after it runs out`}`
          : `${next.number} brings ${qty(next.qty, it.uom)} on ${fmtDate(next.date)}, not enough to last until a new order could arrive`
        : `${next.number} has ${qty(next.qty, it.uom)} on order with no date`
      : "nothing is on order";
    const d = Math.max(0, Math.floor(cover));
    soon.set(it.id, cover);
    const point = Number(it.reorderPoint);
    out.push({
      key: `going_short:${it.id}`,
      kind: "going_short",
      title: onHand <= 0 ? `${it.sku} has run out` : d === 0 ? `${it.sku} runs out within a day` : `${it.sku} runs out in about ${plural(d, "day")}`,
      evidence: `${qty(onHand, it.uom)} on hand, using about ${qty(rate, it.uom)} a day (${qty(usage.get(it.id)!, it.uom)} in the last 4 weeks). ${from ? `${from} takes` : "A delivery takes"} ${plural(lead, "day")}, and ${coming}. It is not on the buy list: ${point > 0 ? `its reorder point is ${qty(point, it.uom)}` : "no reorder point is set"}.`,
      href: `/items/${it.id}`,
      at: round2(rate * lead * Number(it.lastCost || it.standardCost || it.avgCost || 0)),
    });
  }
  // The soonest few: a long list of these says reorder points need a look, not a flag each.
  const cover = (f: Flag) => soon.get(f.key.slice("going_short:".length)) ?? 0;
  return out.sort((a, b) => cover(a) - cover(b)).slice(0, 3);
}

// --- Together ---------------------------------------------------------------------------------------------

/** Every flag that holds today, minus those put aside, the most at stake first. */
export async function flagsFor(db: DbOrTx, orgId: string, opts: { asOf?: string; all?: boolean } = {}): Promise<Flag[]> {
  const asOf = opts.asOf ?? today();
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const modes = modesOf(org?.settings);
  const goods = modes.make || modes.stock || modes.sellOnline;
  const lists = await Promise.all([
    goods ? poLate(db, orgId, asOf) : Promise.resolve([]),
    modes.make || modes.serve ? jobCost(db, orgId, modes) : Promise.resolve([]),
    modes.make ? jobLate(db, orgId, asOf) : Promise.resolve([]),
    slowPayers(db, orgId, asOf),
    goods ? goingShort(db, orgId, asOf) : Promise.resolve([]),
  ]);
  let flags = lists.flat();
  if (!opts.all) {
    const aside = await db.select({ key: flagDismissals.key }).from(flagDismissals).where(and(eq(flagDismissals.orgId, orgId), gt(flagDismissals.until, asOf)));
    const hidden = new Set(aside.map((a) => a.key));
    flags = flags.filter((f) => !hidden.has(f.key));
  }
  // The biggest of each kind first, so one kind cannot fill the card; then the rest by what is at stake.
  flags.sort((a, b) => b.at - a.at);
  const firsts = new Set<string>();
  const lead = flags.filter((f) => (firsts.has(f.kind) ? false : (firsts.add(f.kind), true)));
  return [...lead, ...flags.filter((f) => !lead.includes(f))];
}

/** Put a flag aside: hidden until the day given, then back if it still holds. */
export async function dismissFlag(db: DbOrTx, actor: { orgId: string; userId: string }, key: string, forDays = 14, asOf = today()) {
  if (!/^(po_late|job_cost|job_late|slow_payer|going_short):[0-9a-f-]{36}$/.test(key)) throw new Error("Not a flag.");
  const until = addDays(asOf, forDays);
  await db
    .insert(flagDismissals)
    .values({ orgId: actor.orgId, key, until, userId: actor.userId })
    .onConflictDoUpdate({ target: [flagDismissals.orgId, flagDismissals.key], set: { until, userId: actor.userId, updatedAt: new Date() } });
  await audit(db, { ...actor, action: "flag.dismiss", entityType: "flag", entityId: null, data: { key, until } });
  return until;
}
