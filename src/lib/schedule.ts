/**
 * The schedule: when each open step of each job will run, worked out from the
 * hours a day each work center runs, the days the shop works, the order of
 * each work center's queue, and what each job has to wait for (its material,
 * the step before, a vendor). Pure: the same input gives the same dates on
 * the server and in a test, and nothing here reads the clock or the database.
 *
 * Time is counted in working days from today: 2.5 is half way through the
 * third working day. A work center gets through its hours a day at an even
 * pace, so a 4 hour step at a center that runs 8 hours takes half a day. A
 * center never sits idle while a step that has arrived is waiting: of the
 * steps that are there, it takes the one highest in its queue.
 */

export type ShopCalendar = {
  /** The weekdays the shop works: 0 is Sunday, 6 is Saturday. */
  days: number[];
  /** Days off, as YYYY-MM-DD. */
  closed: string[];
};

export const DEFAULT_CALENDAR: ShopCalendar = { days: [1, 2, 3, 4, 5], closed: [] };
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

const DAY = 86_400_000;
const EPS = 1e-9;
const at = (d: string) => Date.parse(`${d}T12:00:00Z`);
const isoOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A date some days on, in calendar days. Works on the date alone, so no time zone can shift it. */
export const plusDays = (d: string, n: number) => isoOf(at(d) + Math.round(n) * DAY);
/** Calendar days from one date to another. */
export const daysBetween = (from: string, to: string) => Math.round((at(to) - at(from)) / DAY);

/** A calendar as stored made safe to use: real weekdays, real dates, and never a shop that works no day at all. */
export function cleanCalendar(c?: Partial<ShopCalendar> | null): ShopCalendar {
  const days = [...new Set((c?.days ?? DEFAULT_CALENDAR.days).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
  const closed = [...new Set((c?.closed ?? []).filter((d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(at(d))))].sort();
  return { days: days.length ? days : [...DEFAULT_CALENDAR.days], closed };
}

export function isWorkingDay(c: ShopCalendar, d: string) {
  return c.days.includes(new Date(at(d)).getUTCDay()) && !c.closed.includes(d);
}

/** The first working day on or after a date. */
export function workingDayOnOrAfter(c: ShopCalendar, d: string) {
  let x = d;
  // A year of days off in a row is a mistake in the calendar, not a plan: stop looking and use the date.
  for (let i = 0; i < 370; i++) {
    if (isWorkingDay(c, x)) return x;
    x = plusDays(x, 1);
  }
  return d;
}

/** The working day after a date; with n, that many working days on. */
export function nextWorkingDay(c: ShopCalendar, d: string, n = 1) {
  let x = d;
  for (let i = 0; i < n; i++) x = workingDayOnOrAfter(c, plusDays(x, 1));
  return x;
}

/** Working days from one date to a later one, not counting the first: Friday to Monday is 1. */
export function workingDaysBetween(c: ShopCalendar, from: string, to: string) {
  let n = 0;
  for (let x = plusDays(from, 1), i = 0; x <= to && i < 4000; x = plusDays(x, 1), i++) if (isWorkingDay(c, x)) n++;
  return n;
}

/** The shop's working days counted from today: day(0) is today, or the next day it works. */
class WorkDays {
  private list: string[];
  private memo = new Map<string, number>();
  constructor(
    private cal: ShopCalendar,
    today: string,
  ) {
    this.list = [workingDayOnOrAfter(cal, today)];
  }
  day(i: number): string {
    const k = Math.max(0, Math.floor(i));
    while (this.list.length <= k) this.list.push(nextWorkingDay(this.cal, this.list[this.list.length - 1]));
    return this.list[k];
  }
  /** Which working day a date is: the first one on or after it. Today or earlier is 0. */
  index(d: string): number {
    if (d <= this.list[0]) return 0;
    const known = this.memo.get(d);
    if (known !== undefined) return known;
    let i = 0;
    while (this.day(i) < d && i < 5000) i++;
    this.memo.set(d, i);
    return i;
  }
}

export type PlanCenter = { id: string; hoursPerDay: number };

export type PlanOp = {
  id: string;
  /** The work center it queues at. None: it takes its hours without waiting in a queue. */
  centerId: string | null;
  /** Hours of work left on it. */
  hours: number;
  /** A step a vendor does: the calendar days the parts are away, in place of hours. */
  awayDays?: number | null;
  /** A step already at the vendor: the day the parts are due back. */
  dueBack?: string | null;
  /** Started and not finished: it has the work center now. */
  running?: boolean;
  /** Its place in the queue, where someone has set the order by hand. */
  rank?: number | null;
  /** It cannot start before this day, whatever the step before it does: a part it needs is not in. */
  notBefore?: string | null;
};

export type PlanJob = {
  id: string;
  /** 1 goes first; jobs of the same priority go by due date. */
  priority: number;
  due: string | null;
  /** Breaks ties, and names the job: its number. */
  label: string;
  /** It cannot start before this day: its material is not in, or it is held. */
  notBefore?: string | null;
  /** The steps still open, in the order they are done. */
  ops: PlanOp[];
};

export type PlanSlot = {
  opId: string;
  jobId: string;
  /** In working days from today. */
  start: number;
  end: number;
  startOn: string;
  endOn: string;
  /** What decided when it starts: its place in the queue, the step before it, or the day the job may start. None: it starts now. */
  after: "queue" | "step" | "start" | null;
};

export type PlanResult = {
  slots: Record<string, PlanSlot>;
  jobs: Record<string, { finishOn: string; daysLate: number }>;
  /** Each work center's queue: the order it takes steps in as they arrive. */
  queues: Record<string, string[]>;
  /** Each work center's steps in the order they will run. */
  order: Record<string, string[]>;
  /** The day each work center gets through the work it has. */
  freeOn: Record<string, string>;
};

type Keyed = { op: PlanOp; job: PlanJob; i: number };

const byDue = (a: Keyed, b: Keyed) => a.job.priority - b.job.priority || (a.job.due ?? "9999-12-31").localeCompare(b.job.due ?? "9999-12-31");
const byDefault = (a: Keyed, b: Keyed) => byDue(a, b) || a.job.label.localeCompare(b.job.label) || a.i - b.i;

/**
 * A work center's queue. Steps that are running come first. Steps someone has
 * put in order keep that order. Every other step goes by its job's priority
 * and due date, and slots in ahead of the first step in the hand-set order
 * whose job is due later, so a new job is not buried behind an order made
 * before it existed.
 */
export function queueOrder(steps: Keyed[]): Keyed[] {
  const running = steps.filter((s) => s.op.running).sort(byDefault);
  const rest = steps.filter((s) => !s.op.running);
  const ranked = rest.filter((s) => s.op.rank != null).sort((a, b) => Number(a.op.rank) - Number(b.op.rank) || byDefault(a, b));
  const loose = rest.filter((s) => s.op.rank == null).sort(byDefault);
  const out = [...ranked];
  for (const s of loose) {
    // Past every step already placed that is due no later, so loose steps stay in their own order.
    let at = out.findIndex((x) => x.op.rank != null && byDue(x, s) > 0);
    if (at < 0) at = out.length;
    while (at > 0 && out[at - 1].op.rank == null && byDefault(out[at - 1], s) > 0) at--;
    out.splice(at, 0, s);
  }
  return [...running, ...out];
}

/** Work out when every open step runs. */
export function plan(input: { today: string; calendar?: Partial<ShopCalendar> | null; centers: PlanCenter[]; jobs: PlanJob[] }): PlanResult {
  const cal = cleanCalendar(input.calendar);
  const wd = new WorkDays(cal, input.today);
  const rate = new Map(input.centers.map((c) => [c.id, c.hoursPerDay > 0 ? c.hoursPerDay : 8]));
  type Node = Keyed & { ready: number | null; why: "start" | "step" | null; done: boolean };
  const nodes: Node[] = [];
  const byJob = new Map<string, Node[]>();
  // The first day a step may start for reasons of its own: the job's start day for its first step, and any day the step itself waits for.
  const floorOf = (job: PlanJob, op: PlanOp, i: number) => Math.max(i === 0 && job.notBefore ? wd.index(job.notBefore) : 0, op.notBefore ? wd.index(op.notBefore) : 0);
  for (const job of input.jobs) {
    const list: Node[] = job.ops.map((op, i) => {
      const floor = op.running ? 0 : floorOf(job, op, i);
      return { op, job, i, ready: i === 0 || op.running ? floor : null, why: i === 0 && floor > 0 ? "start" : null, done: false };
    });
    byJob.set(job.id, list);
    nodes.push(...list);
  }
  const queued = (n: Node) => !!n.op.centerId && rate.has(n.op.centerId) && n.op.awayDays == null && !n.op.dueBack;

  // Each work center's queue, and each step's place in it.
  const queues: Record<string, string[]> = {};
  const place = new Map<string, number>();
  for (const c of input.centers) {
    const q = queueOrder(nodes.filter((n) => queued(n) && n.op.centerId === c.id));
    queues[c.id] = q.map((n) => n.op.id);
    q.forEach((n, i) => place.set(n.op.id, i));
  }

  const slots: Record<string, PlanSlot> = {};
  const clock = new Map<string, number>();
  let left = nodes.length;
  const put = (n: Node, start: number, end: number, after: PlanSlot["after"]) => {
    const s = Math.max(0, start);
    const e = Math.max(s, end);
    const startDay = Math.floor(s + EPS);
    slots[n.op.id] = { opId: n.op.id, jobId: n.job.id, start: s, end: e, startOn: wd.day(startDay), endOn: wd.day(Math.max(startDay, Math.ceil(e - EPS) - 1)), after };
    n.done = true;
    left--;
    const next = byJob.get(n.job.id)![n.i + 1];
    if (next && !next.done && next.ready === null) {
      const floor = floorOf(next.job, next.op, next.i);
      next.ready = Math.max(e, floor);
      next.why = floor > e + EPS ? "start" : "step";
    }
  };

  let guard = nodes.length * 4 + 10;
  while (left > 0 && guard-- > 0) {
    // Steps that wait in no queue go as soon as they can: a vendor's step, or one with no work center.
    let moved = true;
    while (moved) {
      moved = false;
      for (const n of nodes) {
        if (n.done || n.ready === null || queued(n)) continue;
        const ready = n.ready;
        if (n.op.dueBack) {
          // Out already: back on the day it is due, or today if that day has passed; the next step starts the working day after.
          put(n, 0, wd.index(n.op.dueBack > input.today ? n.op.dueBack : input.today) + 1, null);
        } else if (n.op.awayDays != null) {
          const out = wd.day(Math.floor(ready + EPS));
          const away = Math.max(0, Math.round(n.op.awayDays));
          put(n, ready, away > 0 ? wd.index(plusDays(out, away)) + 1 : ready, ready > EPS ? n.why : null);
        } else {
          put(n, ready, ready + Math.max(0, n.op.hours) / 8, ready > EPS ? n.why : null);
        }
        moved = true;
      }
    }
    if (left <= 0) break;
    // The work center that can start something soonest goes next.
    let best: { c: string; t: number } | null = null;
    for (const c of input.centers) {
      let soonest: number | null = null;
      for (const n of nodes) {
        if (n.done || n.ready === null || n.op.centerId !== c.id || !queued(n)) continue;
        if (soonest === null || n.ready < soonest) soonest = n.ready;
      }
      if (soonest === null) continue;
      const t = Math.max(clock.get(c.id) ?? 0, soonest);
      if (!best || t < best.t - EPS) best = { c: c.id, t };
    }
    if (!best) break;
    // Of the steps that have arrived by then, the one highest in the queue.
    let pick: Node | null = null;
    for (const n of nodes) {
      if (n.done || n.ready === null || n.op.centerId !== best.c || !queued(n) || n.ready > best.t + EPS) continue;
      if (!pick || (place.get(n.op.id) ?? 0) < (place.get(pick.op.id) ?? 0)) pick = n;
    }
    if (!pick) break;
    const end = best.t + Math.max(0, pick.op.hours) / rate.get(best.c)!;
    clock.set(best.c, end);
    put(pick, best.t, end, best.t > (pick.ready ?? 0) + EPS ? "queue" : best.t > EPS ? pick.why : null);
  }

  const today = wd.day(0);
  const jobs: PlanResult["jobs"] = {};
  for (const job of input.jobs) {
    const ends = job.ops.map((o) => slots[o.id]).filter(Boolean);
    const finishOn = ends.length ? ends.reduce((m, s) => (s.endOn > m ? s.endOn : m), ends[0].endOn) : job.notBefore && job.notBefore > today ? workingDayOnOrAfter(cal, job.notBefore) : today;
    jobs[job.id] = { finishOn, daysLate: job.due && finishOn > job.due ? daysBetween(job.due, finishOn) : 0 };
  }
  const order: Record<string, string[]> = {};
  const freeOn: Record<string, string> = {};
  for (const c of input.centers) {
    const mine = (queues[c.id] ?? []).map((id) => slots[id]).filter(Boolean);
    order[c.id] = [...mine].sort((a, b) => a.start - b.start || (place.get(a.opId) ?? 0) - (place.get(b.opId) ?? 0)).map((s) => s.opId);
    freeOn[c.id] = mine.length ? mine.reduce((m, s) => (s.endOn > m ? s.endOn : m), today) : today;
  }
  return { slots, jobs, queues, order, freeOn };
}
