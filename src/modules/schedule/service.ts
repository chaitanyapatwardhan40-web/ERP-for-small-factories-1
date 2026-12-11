import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, items, orgs, purchaseOrders, quoteLines, quotes, routingOperations, salesOrderLines, salesOrders, vendors, workCenters, workOrderOperations, workOrders } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { fmtDay, round4, today as todayIso } from "@/lib/money";
import { stepHours, type Estimate } from "@/lib/estimate";
import { cleanCalendar, daysBetween, nextWorkingDay, plan, plusDays, workingDayOnOrAfter, workingDaysBetween, type PlanJob, type PlanOp, type ShopCalendar } from "@/lib/schedule";
import { activeRouting, explodeForWorkOrder } from "@/modules/items/service";
import { materialsPlan, sourceWords, type Demand, type JobMaterials, type MaterialNeed } from "@/modules/production/materials";
import { availableToSell } from "@/modules/webshop/service";

export class ScheduleError extends Error {}
type Actor = { orgId: string; userId: string };

/** One open step of a job with the days the plan gives it. */
export type StepPlan = {
  opId: string;
  seq: number;
  name: string;
  centerId: string | null;
  /** The work center's name; none for a step a vendor does. */
  center: string | null;
  /** The vendor, for a step done outside. */
  vendor: string | null;
  status: "pending" | "in_progress";
  hoursLeft: number;
  startOn: string;
  endOn: string;
  /** At the vendor now. */
  out: boolean;
  /** The PO it went out on, once there is one. */
  po: { id: string; number: string } | null;
};

export type JobPlan = {
  woId: string;
  number: string;
  status: string;
  itemId: string;
  sku: string;
  itemName: string;
  qty: number;
  priority: number;
  due: string | null;
  /** The day its last step is done. */
  finishOn: string;
  /** The working day after: packed and out. */
  shipOn: string;
  /** Calendar days past its due date; 0 when on time or with no due date. */
  daysLate: number;
  /** Waiting for this day before its next step can begin: its material is not in, or it is held. */
  waitsUntil: string | null;
  /** What for, in words: a part and where it comes from, or "held". */
  waitsFor: string | null;
  steps: StepPlan[];
  order: { id: string; number: string; customer: string; lineId: string; promised: string | null } | null;
};

export type QueueRow = {
  step: StepPlan;
  job: JobPlan;
  /** At the work center now: every step before it is done and the job waits for nothing. */
  here: boolean;
  /** Why it is not there yet. */
  note: string | null;
  /** Its place was set by hand. */
  ranked: boolean;
};

export type CenterPlan = {
  id: string;
  code: string;
  name: string;
  hoursPerDay: number;
  loadHours: number;
  /** The day it gets through what it has. */
  freeOn: string;
  /** Someone has set this queue's order by hand. */
  manual: boolean;
  /** The queue: the order of preference. Of the steps that have arrived when it is free, it takes the one highest here. */
  rows: QueueRow[];
  /** The same steps in the order they will run, which is how the screens list them. */
  next: QueueRow[];
};

/** A job that does not exist yet, asked about to see when it could ship. */
export type ExtraJob = {
  key: string;
  steps: { name: string; centerId: string | null; hours: number; vendorId: string | null }[];
  needs: Demand["lines"];
  /** Where it would stand in the queues: left out, it goes after every job that exists. */
  priority?: number;
  due?: string | null;
};
export type ExtraPlan = { key: string; finishOn: string; material: JobMaterials | null; steps: StepPlan[] };

export type Schedule = {
  today: string;
  calendar: ShopCalendar;
  centers: CenterPlan[];
  /** Every open job, the first to finish first. */
  jobs: JobPlan[];
  byJob: Map<string, JobPlan>;
  /** Steps at a vendor or on their way to one, the first back first. */
  outside: QueueRow[];
  extra: Map<string, ExtraPlan>;
};

const OPEN_WO = ["planned", "released", "in_progress"] as const;
/** Days a vendor's step takes when the vendor has no lead time on file. */
const OUTSIDE_DAYS = 5;

export async function calendarFor(db: DbOrTx, orgId: string): Promise<ShopCalendar> {
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  return cleanCalendar(org?.settings?.calendar);
}

/** The day to plan from and, to try another working week, a calendar in place of the company's. */
export type ScheduleOpts = { today?: string; extra?: ExtraJob[]; calendar?: Partial<ShopCalendar> };

/** What the plan is worked out from, read once: a question about a ship date plans it several times over. */
type Inputs = Awaited<ReturnType<typeof scheduleInputs>>;

async function scheduleInputs(db: DbOrTx, orgId: string, opts: ScheduleOpts = {}) {
  const today = opts.today ?? todayIso();
  const [calendar, centers, wos, vendorRows] = await Promise.all([
    opts.calendar ? Promise.resolve(cleanCalendar(opts.calendar)) : calendarFor(db, orgId),
    db.select().from(workCenters).where(and(eq(workCenters.orgId, orgId), eq(workCenters.active, true))).orderBy(asc(workCenters.code)),
    db
      .select({ wo: workOrders, sku: items.sku, itemName: items.name, lineId: salesOrderLines.id, linePromised: salesOrderLines.promisedDate, orderId: salesOrders.id, orderNumber: salesOrders.number, orderPromised: salesOrders.promisedDate, customer: customers.name })
      .from(workOrders)
      .innerJoin(items, eq(items.id, workOrders.itemId))
      .leftJoin(salesOrderLines, eq(salesOrderLines.id, workOrders.salesOrderLineId))
      .leftJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
      .leftJoin(customers, eq(customers.id, salesOrders.customerId))
      .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.status, [...OPEN_WO])))
      .orderBy(asc(workOrders.number)),
    db.select({ id: vendors.id, name: vendors.name, lead: vendors.leadTimeDays }).from(vendors).where(eq(vendors.orgId, orgId)),
  ]);
  const woIds = wos.map((w) => w.wo.id);
  const [ops, pos, mats] = await Promise.all([
    woIds.length ? db.select().from(workOrderOperations).where(and(eq(workOrderOperations.orgId, orgId), inArray(workOrderOperations.workOrderId, woIds))).orderBy(asc(workOrderOperations.seq)) : Promise.resolve([]),
    woIds.length
      ? db
          .select({ id: purchaseOrders.id, number: purchaseOrders.number, woId: purchaseOrders.workOrderId, vendorId: purchaseOrders.vendorId, status: purchaseOrders.status, expected: purchaseOrders.expectedDate, orderDate: purchaseOrders.orderDate })
          .from(purchaseOrders)
          .where(and(eq(purchaseOrders.orgId, orgId), inArray(purchaseOrders.workOrderId, woIds)))
          .orderBy(asc(purchaseOrders.orderDate))
      : Promise.resolve([]),
    materialsPlan(db, orgId, { today, extra: (opts.extra ?? []).map((e) => ({ key: e.key, lines: e.needs })) }),
  ]);
  return { today, calendar, centers, wos, vendorRows, ops, pos, mats };
}

/**
 * The schedule as it stands: every open job's open steps, placed by the
 * planner (src/lib/schedule.ts). A job waits for its material and for any day
 * it is held until; a step at a vendor is back on its PO's expected date.
 */
export async function loadSchedule(db: DbOrTx, orgId: string, opts: ScheduleOpts = {}): Promise<Schedule> {
  return buildSchedule(await scheduleInputs(db, orgId, opts), opts.extra ?? []);
}

function buildSchedule(input: Inputs, extras: ExtraJob[]): Schedule {
  const { today, calendar, centers, wos, vendorRows, ops, pos, mats } = input;
  const vendor = new Map(vendorRows.map((v) => [v.id, v]));
  const center = new Map(centers.map((c) => [c.id, c]));
  const opsOf = new Map<string, (typeof ops)[number][]>();
  for (const o of ops) opsOf.set(o.workOrderId, [...(opsOf.get(o.workOrderId) ?? []), o]);
  const awayFor = (vendorId: string | null) => {
    const lead = vendorId ? Number(vendor.get(vendorId)?.lead ?? 0) : 0;
    return lead > 0 ? lead : OUTSIDE_DAYS;
  };

  const planJobs: PlanJob[] = [];
  const outNow = new Set<string>();
  const poOf = new Map<string, { id: string; number: string }>();
  // What each job waits longest for, and what each step waits for: a part that is not in, or the day the job is held until.
  const waits = new Map<string, { until: string; what: string }>();
  const stepWait = new Map<string, { until: string; what: string }>();
  const later = (m: Map<string, { until: string; what: string }>, key: string, until: string, what: string) => {
    if (!m.has(key) || until > m.get(key)!.until) m.set(key, { until, what });
  };
  for (const w of wos) {
    const mine = opsOf.get(w.wo.id) ?? [];
    const open = mine.filter((o) => o.status !== "complete");
    const started = w.wo.status === "in_progress" || mine.some((o) => o.status !== "pending" || Number(o.actualHours) > 0);
    // A part holds up the step that uses it. With no step named on the BOM, that is the next step not begun: the job does not go on without it.
    const notBegun = open.filter((o) => o.status === "pending" && !o.outsideVendorId);
    for (const need of mats.jobs.get(w.wo.id)?.needs ?? []) {
      if (need.short <= 0 || need.readyOn <= today) continue;
      const at = need.opSeq == null ? notBegun[0] : notBegun.find((o) => o.seq >= need.opSeq!);
      if (!at) continue;
      const what = `${need.sku} ${sourceWords(need)}`;
      later(stepWait, at.id, need.readyOn, what);
      later(waits, w.wo.id, need.readyOn, what);
    }
    // Held: a job not started yet does not start before the day it is held until.
    if (!started && open.length && w.wo.scheduledStart && w.wo.scheduledStart > today) {
      later(stepWait, open[0].id, w.wo.scheduledStart, "held");
      later(waits, w.wo.id, w.wo.scheduledStart, "held");
    }
    // A vendor's step and its PO are matched by vendor: the first open step takes the newest PO not yet used.
    const jobPos = pos.filter((p) => p.woId === w.wo.id && p.status !== "cancelled");
    const used = new Set<string>();
    const planOps: PlanOp[] = open.map((o) => {
      const notBefore = stepWait.get(o.id)?.until ?? null;
      if (o.outsideVendorId) {
        const po = jobPos.find((p) => p.vendorId === o.outsideVendorId && !used.has(p.id));
        if (po) {
          used.add(po.id);
          poOf.set(o.id, { id: po.id, number: po.number });
        }
        if (po && ["sent", "confirmed", "partially_received"].includes(po.status)) {
          outNow.add(o.id);
          return { id: o.id, centerId: null, hours: 0, dueBack: po.expected ?? plusDays(po.orderDate, awayFor(o.outsideVendorId)), running: true };
        }
        // Back already and not ticked off: nothing left to wait for.
        if (po && ["received", "closed"].includes(po.status)) return { id: o.id, centerId: null, hours: 0, awayDays: 0 };
        return { id: o.id, centerId: null, hours: 0, awayDays: awayFor(o.outsideVendorId), notBefore };
      }
      const left = Math.max(0, round4(Number(o.plannedSetupHours) + Number(o.plannedRunHours) - Number(o.actualHours)));
      const running = o.status === "in_progress";
      // Over its hours and still going: allow it a little more, not nothing.
      return { id: o.id, centerId: o.workCenterId, hours: running ? Math.max(left, 0.25) : left, running, rank: o.queueRank, notBefore };
    });
    planJobs.push({ id: w.wo.id, label: w.wo.number, priority: w.wo.priority, due: w.wo.dueDate, notBefore: null, ops: planOps });
  }
  for (const e of extras) {
    const m = mats.extra.get(e.key);
    planJobs.push({
      id: `extra:${e.key}`,
      label: `~${e.key}`,
      // With no place given, after every job that exists: it gets the time they leave.
      priority: e.priority ?? 99,
      due: e.due ?? null,
      notBefore: m && !m.clear && m.readyOn > today ? m.readyOn : null,
      ops: e.steps.map((s, i) => (s.vendorId ? { id: `extra:${e.key}:${i}`, centerId: null, hours: 0, awayDays: awayFor(s.vendorId) } : { id: `extra:${e.key}:${i}`, centerId: s.centerId, hours: Math.max(0, s.hours) })),
    });
  }

  const result = plan({ today, calendar, centers: centers.map((c) => ({ id: c.id, hoursPerDay: Number(c.capacityHoursPerDay) })), jobs: planJobs });
  const first = workingDayOnOrAfter(calendar, today);

  const stepOf = (o: { id: string; seq: number; name: string; workCenterId: string | null; outsideVendorId: string | null; status: string }, hours: number): StepPlan => {
    const slot = result.slots[o.id];
    return {
      opId: o.id,
      seq: o.seq,
      name: o.name,
      centerId: o.outsideVendorId ? null : o.workCenterId,
      center: o.outsideVendorId ? null : (o.workCenterId ? (center.get(o.workCenterId)?.name ?? null) : null),
      vendor: o.outsideVendorId ? (vendor.get(o.outsideVendorId)?.name ?? "Outside") : null,
      status: o.status === "in_progress" ? "in_progress" : "pending",
      hoursLeft: hours,
      startOn: slot?.startOn ?? first,
      endOn: slot?.endOn ?? first,
      out: outNow.has(o.id),
      po: poOf.get(o.id) ?? null,
    };
  };
  const hoursOf = new Map(planJobs.flatMap((j) => j.ops.map((o) => [o.id, o.hours] as const)));
  const byJob = new Map<string, JobPlan>();
  for (const w of wos) {
    const open = (opsOf.get(w.wo.id) ?? []).filter((o) => o.status !== "complete");
    const r = result.jobs[w.wo.id];
    const wait = waits.get(w.wo.id);
    byJob.set(w.wo.id, {
      woId: w.wo.id,
      number: w.wo.number,
      status: w.wo.status,
      itemId: w.wo.itemId,
      sku: w.sku,
      itemName: w.itemName,
      qty: Number(w.wo.qty),
      priority: w.wo.priority,
      due: w.wo.dueDate,
      finishOn: r.finishOn,
      shipOn: nextWorkingDay(calendar, r.finishOn),
      daysLate: r.daysLate,
      waitsUntil: wait?.until ?? null,
      waitsFor: wait?.what ?? null,
      steps: open.map((o) => stepOf(o, hoursOf.get(o.id) ?? 0)),
      order: w.orderId && w.lineId ? { id: w.orderId, number: w.orderNumber ?? "", customer: w.customer ?? "", lineId: w.lineId, promised: w.linePromised ?? w.orderPromised ?? null } : null,
    });
  }
  const rowOf = new Map<string, QueueRow>();
  for (const job of byJob.values()) {
    job.steps.forEach((step, i) => {
      const before = i > 0 ? job.steps[i - 1] : null;
      // What this step itself waits for, when that day is later than the step before it ends.
      const wait = stepWait.get(step.opId);
      const waiting = wait && wait.until > today && (!before || wait.until > before.endOn) ? wait : null;
      const note =
        step.status === "in_progress" || step.out
          ? null
          : waiting
            ? waiting.what === "held"
              ? `held until ${fmtDay(waiting.until)}`
              : `material ${fmtDay(waiting.until)}: ${waiting.what}`
            : before
              ? `after ${before.name}, ${fmtDay(before.endOn)}`
              : null;
      const raw = (opsOf.get(job.woId) ?? []).find((o) => o.id === step.opId);
      rowOf.set(step.opId, { step, job, here: step.status === "in_progress" || (!before && !waiting), note, ranked: raw?.queueRank != null });
    });
  }
  const centerPlans: CenterPlan[] = centers.map((c) => {
    const rows = (result.queues[c.id] ?? []).map((id) => rowOf.get(id)).filter((r): r is QueueRow => !!r);
    const next = (result.order[c.id] ?? []).map((id) => rowOf.get(id)).filter((r): r is QueueRow => !!r);
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      hoursPerDay: Number(c.capacityHoursPerDay),
      loadHours: round4(rows.reduce((s, r) => s + r.step.hoursLeft, 0)),
      freeOn: rows.reduce((m, r) => (r.step.endOn > m ? r.step.endOn : m), first),
      manual: rows.some((r) => r.ranked),
      rows,
      next,
    };
  });
  const jobs = [...byJob.values()].sort((a, b) => a.finishOn.localeCompare(b.finishOn) || a.number.localeCompare(b.number));
  const outside = [...rowOf.values()].filter((r) => r.step.vendor).sort((a, b) => a.step.endOn.localeCompare(b.step.endOn));
  const extra = new Map<string, ExtraPlan>();
  for (const e of extras) {
    const r = result.jobs[`extra:${e.key}`];
    extra.set(e.key, {
      key: e.key,
      finishOn: r.finishOn,
      material: mats.extra.get(e.key) ?? null,
      steps: e.steps.map((s, i) => stepOf({ id: `extra:${e.key}:${i}`, seq: (i + 1) * 10, name: s.name, workCenterId: s.centerId, outsideVendorId: s.vendorId, status: "pending" }, s.vendorId ? 0 : s.hours)),
    });
  }
  // By name, the way the screens list work centers.
  centerPlans.sort((a, b) => a.name.localeCompare(b.name));
  return { today, calendar, centers: centerPlans, jobs, byJob, outside, extra };
}

/** Set a work center's queue: the steps given, in that order. Steps that join later slot in by due date. */
export async function reorderQueue(db: DbOrTx, actor: Actor, centerId: string, opIds: string[]) {
  const [wc] = await db.select().from(workCenters).where(and(eq(workCenters.id, centerId), eq(workCenters.orgId, actor.orgId)));
  if (!wc) throw new ScheduleError("Work center not found");
  const ids = [...new Set(opIds)];
  if (!ids.length) return;
  const mine = await db
    .select({ id: workOrderOperations.id })
    .from(workOrderOperations)
    .where(and(eq(workOrderOperations.orgId, actor.orgId), eq(workOrderOperations.workCenterId, centerId), inArray(workOrderOperations.id, ids)));
  const ok = new Set(mine.map((m) => m.id));
  let rank = 0;
  for (const id of ids) {
    if (!ok.has(id)) continue;
    rank += 10;
    await db.update(workOrderOperations).set({ queueRank: rank, updatedAt: new Date() }).where(eq(workOrderOperations.id, id));
  }
  await audit(db, { ...actor, action: "schedule.reorder", entityType: "work_center", entityId: centerId, data: { steps: ok.size } });
}

/**
 * Move one step at its work center: first, one earlier or one later. The
 * steps are taken in the order they run today, the way the screens list them,
 * and that order with the move made becomes the queue.
 */
export async function moveInQueue(db: DbOrTx, actor: Actor, opId: string, to: "top" | "up" | "down", today?: string) {
  const [op] = await db.select().from(workOrderOperations).where(and(eq(workOrderOperations.id, opId), eq(workOrderOperations.orgId, actor.orgId)));
  if (!op?.workCenterId) throw new ScheduleError("That step is not in a work center's queue");
  const s = await loadSchedule(db, actor.orgId, { today });
  const rows = s.centers.find((c) => c.id === op.workCenterId)?.next ?? [];
  // What is running stays where it is: the queue is what comes after it.
  const fixed = rows.filter((r) => r.step.status === "in_progress").map((r) => r.step.opId);
  const ids = rows.filter((r) => r.step.status !== "in_progress").map((r) => r.step.opId);
  const i = ids.indexOf(opId);
  if (i < 0) throw new ScheduleError(fixed.includes(opId) ? "That step is running; it already has the work center" : "That step is not waiting in this queue");
  const j = to === "top" ? 0 : to === "up" ? Math.max(0, i - 1) : Math.min(ids.length - 1, i + 1);
  if (j === i) return;
  ids.splice(i, 1);
  ids.splice(j, 0, opId);
  await reorderQueue(db, actor, op.workCenterId, ids);
}

/** Back to due-date order: forget the order set by hand at a work center. */
export async function clearQueueOrder(db: DbOrTx, actor: Actor, centerId: string) {
  await db
    .update(workOrderOperations)
    .set({ queueRank: null, updatedAt: new Date() })
    .where(and(eq(workOrderOperations.orgId, actor.orgId), eq(workOrderOperations.workCenterId, centerId), sql`${workOrderOperations.queueRank} is not null`));
  await audit(db, { ...actor, action: "schedule.due_order", entityType: "work_center", entityId: centerId });
}

// --- When could it ship ------------------------------------------------------------------------------------------

/** A line someone asks a date for: a part in Items, or a part that exists only as an estimate on a quote. */
export type AskLine = { key: string; label: string; qty: number; itemId?: string | null; estimate?: Estimate | null };

export type ShipDate = {
  key: string;
  label: string;
  qty: number;
  /** The first day it could leave. */
  shipOn: string;
  /** Calendar days from today, as a lead time is quoted. */
  days: number;
  workingDays: number;
  /** On the shelf now: nothing to make or wait for. */
  fromShelf: boolean;
  /** The part it waits for, when material decides the start. */
  material: { on: string; text: string } | null;
  steps: StepPlan[];
};

/** The priority a new job gets. */
const NEW_JOB_PRIORITY = 5;

/**
 * The first day each line could ship if it were ordered today. Each line is
 * planned as the job it would become: at the usual priority, due on the date
 * being offered, so it stands in each queue where the real job will. The
 * search starts from the date it gets behind every job that exists and moves
 * earlier while the date still holds and no job that is on time is made late
 * by it. Material comes from what the open jobs leave on the shelf, what is on
 * order, or a lead time away.
 */
export async function shipDates(db: DbOrTx, orgId: string, lines: AskLine[], opts: { today?: string; claimed?: Map<string, number> } = {}): Promise<{ today: string; lines: ShipDate[]; shipOn: string | null }> {
  const today = opts.today ?? todayIso();
  const ids = [...new Set(lines.map((l) => l.itemId).filter((x): x is string => !!x))];
  const [itemRows, free] = await Promise.all([
    ids.length ? db.select({ id: items.id, type: items.type, sku: items.sku }).from(items).where(and(eq(items.orgId, orgId), inArray(items.id, ids))) : Promise.resolve([]),
    availableToSell(db, orgId, ids),
  ]);
  const item = new Map(itemRows.map((i) => [i.id, i]));
  const extra: ExtraJob[] = [];
  const shelf = new Set<string>();
  const left = new Map(free);
  // Stock the asker already has a claim on (an order asking about its own lines) is theirs to ship.
  for (const [id, qty] of opts.claimed ?? []) left.set(id, (left.get(id) ?? 0) + qty);
  for (const l of lines) {
    const qty = Number(l.qty);
    if (!(qty > 0)) continue;
    if (l.itemId && item.has(l.itemId)) {
      const it = item.get(l.itemId)!;
      if (it.type === "service") continue;
      // Enough on the shelf that no open order has a claim on: it ships from there.
      if ((left.get(it.id) ?? 0) >= qty) {
        left.set(it.id, (left.get(it.id) ?? 0) - qty);
        shelf.add(l.key);
        continue;
      }
      if (it.type === "make") {
        const routing = await activeRouting(db, orgId, it.id);
        const steps = routing ? await db.select().from(routingOperations).where(eq(routingOperations.routingId, routing.id)).orderBy(asc(routingOperations.seq)) : [];
        const needs = await explodeForWorkOrder(db, orgId, it.id, qty);
        extra.push({
          key: l.key,
          steps: steps.map((s) => ({ name: s.name, centerId: s.workCenterId, hours: round4(Number(s.setupHours) + Number(s.runHoursPerUnit) * qty), vendorId: s.outsideVendorId })),
          needs: needs.map((n) => ({ itemId: n.itemId, qty: n.qty })),
        });
      } else {
        extra.push({ key: l.key, steps: [], needs: [{ itemId: it.id, qty }] });
      }
    } else if (l.estimate && (l.estimate.steps.length || l.estimate.material.length)) {
      extra.push({
        key: l.key,
        steps: l.estimate.steps.map((s) => ({ name: s.name, centerId: s.vendorId ? null : s.workCenterId, hours: stepHours(s, qty), vendorId: s.vendorId })),
        needs: l.estimate.material.map((m) => ({ itemId: m.itemId, qty: round4((Number(m.per) || 0) * qty), label: m.description })),
      });
    }
  }
  const input = await scheduleInputs(db, orgId, { today, extra });
  const cal = input.calendar;
  const shipOf = (s: Schedule, key: string) => nextWorkingDay(cal, s.extra.get(key)!.finishOn);
  const withDue = (due: Map<string, string> | null) => buildSchedule(input, extra.map((e) => ({ ...e, priority: due ? NEW_JOB_PRIORITY : 99, due: due?.get(e.key) ?? null })));
  // As things stand without these lines, to see what they would push back.
  const before = buildSchedule(input, []);
  const harms = (s: Schedule) => before.jobs.filter((j) => j.due && (s.byJob.get(j.woId)?.finishOn ?? j.finishOn) > j.finishOn && (s.byJob.get(j.woId)?.finishOn ?? j.finishOn) > j.due);
  // Behind every job that exists: the latest it would ever be.
  let s = withDue(null);
  let offer = new Map(extra.map((e) => [e.key, shipOf(s, e.key)]));
  if (extra.length) {
    // Entered with that date it stands by due date like any job. If that makes a job late, offer a date after that job's instead.
    let t = withDue(offer);
    for (let i = 0; i < 4 && harms(t).length; i++) {
      const after = harms(t).reduce((m, j) => (j.due! > m ? j.due! : m), "");
      offer = new Map(extra.map((e) => [e.key, offer.get(e.key)! > after ? offer.get(e.key)! : nextWorkingDay(cal, after)]));
      t = withDue(offer);
    }
    const kept = (x: Schedule, dates: Map<string, string>) => extra.every((e) => shipOf(x, e.key) <= dates.get(e.key)!);
    if (kept(t, offer)) {
      s = t;
      // Then the earliest date that still holds, a line at a time: from the day it would ship if it went ahead of everything, a working day at a time.
      for (const e of extra) {
        const trial = new Map(offer);
        trial.set(e.key, today);
        let d = shipOf(withDue(trial), e.key);
        for (let n = 0; n < 45 && d < offer.get(e.key)!; n++, d = nextWorkingDay(cal, d)) {
          trial.set(e.key, d);
          const x = withDue(trial);
          if (kept(x, trial) && !harms(x).length) {
            offer = new Map(trial);
            s = x;
            break;
          }
        }
      }
    }
  }
  const out: ShipDate[] = [];
  const base = workingDayOnOrAfter(cal, today);
  const done = (key: string, label: string, qty: number, shipOn: string, more: Pick<ShipDate, "fromShelf" | "material" | "steps">) =>
    out.push({ key, label, qty, shipOn, days: Math.max(0, daysBetween(today, shipOn)), workingDays: workingDaysBetween(cal, base, shipOn), ...more });
  for (const l of lines) {
    if (shelf.has(l.key)) {
      done(l.key, l.label, Number(l.qty), nextWorkingDay(cal, base), { fromShelf: true, material: null, steps: [] });
      continue;
    }
    const e = s.extra.get(l.key);
    if (!e) continue;
    const last: MaterialNeed | null = e.material && !e.material.clear ? e.material.last : null;
    done(l.key, l.label, Number(l.qty), offer.get(l.key) ?? nextWorkingDay(cal, e.finishOn), {
      fromShelf: false,
      material: last && e.material ? { on: e.material.readyOn, text: `${last.sku} ${sourceWords(last)}` } : null,
      steps: e.steps,
    });
  }
  return { today, lines: out, shipOn: out.reduce<string | null>((m, l) => (!m || l.shipOn > m ? l.shipOn : m), null) };
}

/** A job's open steps and their days, in a line. */
export function stepsWords(steps: StepPlan[]): string[] {
  return steps.map((s) => {
    if (s.vendor) return s.out ? `at ${s.vendor} until ${fmtDay(s.endOn)}` : `out at ${s.vendor} to ${fmtDay(s.endOn)}`;
    return `${s.name} ${s.startOn === s.endOn ? fmtDay(s.endOn) : `${fmtDay(s.startOn)} to ${fmtDay(s.endOn)}`}`;
  });
}

/** In a line: what a ship date rests on. */
export function shipDateWords(d: ShipDate): string {
  if (d.fromShelf) return "On the shelf now.";
  const parts: string[] = [];
  if (d.material) parts.push(`material ${fmtDay(d.material.on)} (${d.material.text})`);
  parts.push(...stepsWords(d.steps));
  return parts.length ? `${parts.join(" · ")}.` : "Nothing to make or wait for.";
}

/** In a line: what is left on a job and when, with what it waits for first. */
export function jobWords(j: JobPlan): string {
  const parts: string[] = [];
  if (j.waitsUntil) parts.push(j.waitsFor === "held" ? `held until ${fmtDay(j.waitsUntil)}` : `material ${fmtDay(j.waitsUntil)} (${j.waitsFor})`);
  parts.push(...stepsWords(j.steps));
  return parts.join(" · ");
}

/** A day as it is said beside today: "today", "tomorrow", or the day. */
export function dayWords(d: string, today: string): string {
  const n = daysBetween(today, d);
  return n <= 0 ? "today" : n === 1 ? "tomorrow" : fmtDay(d);
}

/** Each work center's next steps on jobs that are on the floor, in the order they will run. */
export function nextUp(s: Schedule, count = 3) {
  return s.centers
    .map((c) => {
      const rows = c.next.filter((r) => r.job.status !== "planned");
      return { id: c.id, code: c.code, name: c.name, total: rows.length, rows: rows.slice(0, count) };
    })
    .filter((c) => c.total > 0);
}

/** Change the days the shop works: the weekdays, and a day off added or taken away. */
export async function saveCalendar(db: DbOrTx, actor: Actor, patch: { days?: number[]; addClosed?: string; removeClosed?: string }) {
  const [org] = await db.select().from(orgs).where(eq(orgs.id, actor.orgId));
  if (!org) throw new ScheduleError("Company not found");
  const now = cleanCalendar(org.settings.calendar);
  if (patch.days && !patch.days.length) throw new ScheduleError("Tick at least one day the shop works");
  const closed = new Set(now.closed);
  if (patch.addClosed) closed.add(patch.addClosed);
  if (patch.removeClosed) closed.delete(patch.removeClosed);
  const calendar = cleanCalendar({ days: patch.days ?? now.days, closed: [...closed] });
  await db.update(orgs).set({ settings: { ...org.settings, calendar }, updatedAt: new Date() }).where(eq(orgs.id, org.id));
  await audit(db, { ...actor, action: "schedule.calendar", entityType: "org", entityId: org.id, data: patch });
  return calendar;
}

/** When an order's open lines will ship: its jobs as scheduled, and the lines with no job yet as if made from today. */
export async function orderShipDates(db: DbOrTx, orgId: string, orderId: string, opts: { today?: string } = {}) {
  const today = opts.today ?? todayIso();
  const lines = await db
    .select({ l: salesOrderLines, sku: items.sku, name: items.name, type: items.type })
    .from(salesOrderLines)
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(and(eq(salesOrderLines.orgId, orgId), eq(salesOrderLines.orderId, orderId)))
    .orderBy(asc(salesOrderLines.lineNo));
  const open = lines.filter((x) => x.type !== "service" && Number(x.l.qty) - Number(x.l.qtyShipped) - Number(x.l.qtyCancelled) > 1e-9);
  const jobs = open.length
    ? await db
        .select({ id: workOrders.id, lineId: workOrders.salesOrderLineId })
        .from(workOrders)
        .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.salesOrderLineId, open.map((x) => x.l.id)), inArray(workOrders.status, [...OPEN_WO])))
    : [];
  const jobOf = new Map(jobs.map((j) => [j.lineId, j.id]));
  const ask = open.filter((x) => !jobOf.has(x.l.id)).map((x) => ({ key: x.l.id, label: x.sku, qty: Number(x.l.qty) - Number(x.l.qtyShipped) - Number(x.l.qtyCancelled), itemId: x.l.itemId }));
  // An order that already counts against the shelf (see availableToSell) keeps its own claim.
  const [order] = await db.select({ status: salesOrders.status, source: salesOrders.source }).from(salesOrders).where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, orgId)));
  const counted = !!order && (["confirmed", "in_production", "partially_shipped"].includes(order.status) || (order.status === "draft" && order.source !== "office"));
  const claimed = new Map<string, number>();
  if (counted) for (const a of ask) claimed.set(a.itemId, (claimed.get(a.itemId) ?? 0) + a.qty);
  const [s, asked] = await Promise.all([jobs.length ? loadSchedule(db, orgId, { today }) : Promise.resolve(null), ask.length ? shipDates(db, orgId, ask, { today, claimed }) : Promise.resolve(null)]);
  const out = open.map((x) => {
    const job = jobOf.has(x.l.id) ? (s?.byJob.get(jobOf.get(x.l.id)!) ?? null) : null;
    const a = asked?.lines.find((d) => d.key === x.l.id) ?? null;
    const shipOn = job?.shipOn ?? a?.shipOn ?? null;
    return { lineId: x.l.id, lineNo: x.l.lineNo, sku: x.sku, name: x.name, promised: x.l.promisedDate, job, asked: a, shipOn };
  });
  return { today, lines: out, shipOn: out.reduce<string | null>((m, l) => (l.shipOn && (!m || l.shipOn > m) ? l.shipOn : m), null) };
}

/**
 * When a quote's lines could ship if it were won today, beside the lead time
 * each was quoted at. A part in Items is planned from its routing; a part that
 * exists only on the quote, from its estimate; a charge has nothing to make.
 * `promise` is the date to give the customer: the lead time quoted, or the
 * day the load allows when that is later.
 */
export async function quoteShipDates(db: DbOrTx, orgId: string, quoteId: string, opts: { today?: string } = {}) {
  const today = opts.today ?? todayIso();
  const [q] = await db.select({ id: quotes.id }).from(quotes).where(and(eq(quotes.id, quoteId), eq(quotes.orgId, orgId)));
  if (!q) throw new ScheduleError("Quote not found");
  const rows = await db.select({ l: quoteLines, sku: items.sku }).from(quoteLines).leftJoin(items, eq(items.id, quoteLines.itemId)).where(eq(quoteLines.quoteId, q.id)).orderBy(asc(quoteLines.lineNo));
  const ask: AskLine[] = rows.map(({ l, sku }) => ({ key: l.id, label: sku ?? l.partNo ?? l.description, qty: Number(l.qty), itemId: l.itemId, estimate: l.itemId ? null : l.estimate }));
  const asked = await shipDates(db, orgId, ask, { today });
  const lines = rows.map(({ l, sku }) => {
    const date = asked.lines.find((d) => d.key === l.id) ?? null;
    return { lineId: l.id, lineNo: l.lineNo, label: sku ?? l.partNo ?? l.description, qty: Number(l.qty), quotedDays: l.leadTimeDays, date, longer: !!date && date.days > l.leadTimeDays };
  });
  // The lead time quoted is that of the lines there is something to make or ship for; a charge has none.
  const parts = lines.filter((l) => l.date);
  const maxLead = Math.max(0, ...(parts.length ? parts : lines).map((l) => l.quotedDays));
  // A promise is for a day the shop works: a lead time that lands on a weekend or a day off means the working day after.
  const quotedBy = workingDayOnOrAfter(await calendarFor(db, orgId), plusDays(today, maxLead));
  return { today, lines, shipOn: asked.shipOn, quotedBy, promise: asked.shipOn && asked.shipOn > quotedBy ? asked.shipOn : quotedBy };
}

/** Put the lead times the load allows on a quote's lines: calendar days from today, the way a lead time is quoted. */
export async function useLoadLeadTimes(db: DbOrTx, actor: Actor, quoteId: string, opts: { today?: string } = {}) {
  const d = await quoteShipDates(db, actor.orgId, quoteId, opts);
  let changed = 0;
  for (const l of d.lines) {
    if (!l.date || l.date.days === l.quotedDays) continue;
    await db.update(quoteLines).set({ leadTimeDays: l.date.days, updatedAt: new Date() }).where(eq(quoteLines.id, l.lineId));
    changed++;
  }
  if (changed) await audit(db, { ...actor, action: "quote.lead_times", entityType: "quote", entityId: quoteId, data: { lines: changed } });
  return changed;
}
