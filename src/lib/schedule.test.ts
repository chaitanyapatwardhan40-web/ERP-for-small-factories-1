import { describe, expect, it } from "vitest";
import { cleanCalendar, daysBetween, isWorkingDay, nextWorkingDay, plan, plusDays, queueOrder, workingDaysBetween, type PlanJob, type PlanOp } from "./schedule";

// 2026-12-14 is a Monday.
const MON = "2026-12-14";
const centers = [
  { id: "saw", hoursPerDay: 8 },
  { id: "mill", hoursPerDay: 16 },
  { id: "insp", hoursPerDay: 8 },
];
const op = (id: string, centerId: string | null, hours: number, more: Partial<PlanOp> = {}): PlanOp => ({ id, centerId, hours, ...more });
const job = (id: string, due: string | null, ops: PlanOp[], more: Partial<PlanJob> = {}): PlanJob => ({ id, label: id, priority: 5, due, ops, ...more });

describe("the shop's calendar", () => {
  it("works Monday to Friday unless told otherwise, and never no day at all", () => {
    expect(cleanCalendar(null).days).toEqual([1, 2, 3, 4, 5]);
    expect(cleanCalendar({ days: [] }).days).toEqual([1, 2, 3, 4, 5]);
    expect(cleanCalendar({ days: [6, 1, 1, 9], closed: ["2026-12-25", "nonsense", "2026-12-25"] })).toEqual({ days: [1, 6], closed: ["2026-12-25"] });
  });
  it("skips weekends and days off", () => {
    const cal = cleanCalendar({ closed: ["2026-12-25"] });
    expect(isWorkingDay(cal, "2026-12-12")).toBe(false);
    expect(isWorkingDay(cal, "2026-12-25")).toBe(false);
    expect(nextWorkingDay(cal, "2026-12-11")).toBe("2026-12-14");
    expect(nextWorkingDay(cal, "2026-12-24")).toBe("2026-12-28");
    expect(workingDaysBetween(cal, "2026-12-11", "2026-12-14")).toBe(1);
    expect(workingDaysBetween(cal, "2026-12-21", "2026-12-28")).toBe(4);
    expect(plusDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
  });
});

describe("the plan", () => {
  it("runs a job's steps one after another, each at its work center's pace", () => {
    // Saw 4 h of an 8 h day, mill 8 h of a 16 h day, inspect 2 h: all inside Monday and Tuesday morning.
    const p = plan({ today: MON, centers, jobs: [job("A", "2026-12-18", [op("a1", "saw", 4), op("a2", "mill", 8), op("a3", "insp", 2)])] });
    expect([p.slots.a1.start, p.slots.a1.end]).toEqual([0, 0.5]);
    expect([p.slots.a2.start, p.slots.a2.end]).toEqual([0.5, 1]);
    expect([p.slots.a3.start, p.slots.a3.end]).toEqual([1, 1.25]);
    expect([p.slots.a1.startOn, p.slots.a2.endOn, p.slots.a3.startOn, p.slots.a3.endOn]).toEqual([MON, MON, "2026-12-15", "2026-12-15"]);
    expect(p.slots.a1.after).toBe(null);
    expect(p.slots.a2.after).toBe("step");
    expect(p.jobs.A).toEqual({ finishOn: "2026-12-15", daysLate: 0 });
    expect(p.freeOn.mill).toBe(MON);
  });

  it("carries work over the weekend and a day off", () => {
    // Friday: 20 h at the saw is two and a half days: Friday, Monday, Tuesday morning. With Monday off it ends Wednesday.
    const fri = "2026-12-11";
    const one = plan({ today: fri, centers, jobs: [job("A", null, [op("a1", "saw", 20)])] });
    expect(one.slots.a1.endOn).toBe("2026-12-15");
    const off = plan({ today: fri, calendar: { closed: ["2026-12-14"] }, centers, jobs: [job("A", null, [op("a1", "saw", 20)])] });
    expect(off.slots.a1.endOn).toBe("2026-12-16");
    // Asked on a Saturday, the plan starts on Monday.
    expect(plan({ today: "2026-12-12", centers, jobs: [job("A", null, [op("a1", "saw", 4)])] }).slots.a1.startOn).toBe(MON);
  });

  it("takes the job due first, priority before due date, and says a step waited in the queue", () => {
    const jobs = [job("late", "2026-12-30", [op("l1", "saw", 8)]), job("soon", "2026-12-16", [op("s1", "saw", 8)]), job("rush", "2027-01-30", [op("r1", "saw", 8)], { priority: 1 })];
    const p = plan({ today: MON, centers, jobs });
    expect(p.queues.saw).toEqual(["r1", "s1", "l1"]);
    expect(p.order.saw).toEqual(["r1", "s1", "l1"]);
    expect(p.slots.l1.startOn).toBe("2026-12-16");
    expect(p.slots.l1.after).toBe("queue");
    expect(p.freeOn.saw).toBe("2026-12-16");
  });

  it("does not leave a work center idle while a step that has arrived waits", () => {
    // A is due first but its mill step is behind 8 h at the saw; B is at the mill now, so the mill runs B and A is not held up.
    const p = plan({
      today: MON,
      centers,
      jobs: [job("A", "2026-12-15", [op("a1", "saw", 8), op("a2", "mill", 8)]), job("B", "2026-12-20", [op("b1", "mill", 8)])],
    });
    expect(p.queues.mill).toEqual(["a2", "b1"]);
    expect(p.order.mill).toEqual(["b1", "a2"]);
    expect([p.slots.b1.start, p.slots.b1.end]).toEqual([0, 0.5]);
    expect([p.slots.a2.start, p.slots.a2.end]).toEqual([1, 1.5]);
    expect(p.slots.a2.after).toBe("step");
  });

  it("keeps an order set by hand, slots a new job in by its due date, and puts what is running first", () => {
    const jobs = [
      job("A", "2026-12-16", [op("a1", "saw", 8, { rank: 2 })]),
      job("B", "2026-12-18", [op("b1", "saw", 8, { rank: 1 })]),
      // New since the order was set, and due before both: it goes ahead of the first step in that order that is due later.
      job("C", "2026-12-15", [op("c1", "saw", 8)]),
      // Due between the two: ahead of A? No: B, first in the order, is due later than it, so it goes ahead of B too, behind C.
      job("E", "2026-12-17", [op("e1", "saw", 4)]),
      // Due after everything in the hand-set order: it goes last.
      job("D", "2026-12-30", [op("d1", "saw", 8)]),
      job("R", "2027-03-01", [op("r1", "saw", 2, { running: true })]),
    ];
    const p = plan({ today: MON, centers, jobs });
    expect(p.queues.saw).toEqual(["r1", "c1", "e1", "b1", "a1", "d1"]);
    expect(p.slots.r1.start).toBe(0);
    expect(p.slots.c1.start).toBe(0.25);
    expect(p.slots.b1.start).toBe(1.75);
    // B before A, as set by hand, though A is due first: A ends Thursday, a day after it is due.
    expect(p.slots.a1.start).toBe(2.75);
    expect(p.jobs.A).toEqual({ finishOn: "2026-12-17", daysLate: 1 });
  });

  it("sends a step to a vendor for its days away, and starts the next step the working day after it is back", () => {
    // Out on Friday the 11th for 5 days: back Wednesday the 16th, inspected Thursday.
    const fri = "2026-12-11";
    const p = plan({ today: fri, centers, jobs: [job("A", "2026-12-18", [op("a1", null, 0, { awayDays: 5 }), op("a2", "insp", 4)])] });
    expect([p.slots.a1.startOn, p.slots.a1.endOn]).toEqual([fri, "2026-12-16"]);
    expect([p.slots.a2.startOn, p.slots.a2.endOn]).toEqual(["2026-12-17", "2026-12-17"]);
    // Already out and due back Tuesday; and one due back last week counts as back today.
    const out = plan({ today: MON, centers, jobs: [job("B", null, [op("b1", null, 0, { dueBack: "2026-12-15", awayDays: 5 }), op("b2", "insp", 4)]), job("C", null, [op("c1", null, 0, { dueBack: "2026-12-09" }), op("c2", "saw", 4)])] });
    expect(out.slots.b1.endOn).toBe("2026-12-15");
    expect(out.slots.b2.startOn).toBe("2026-12-16");
    expect(out.slots.c1.endOn).toBe(MON);
    expect(out.slots.c2.startOn).toBe("2026-12-15");
  });

  it("holds a job until its material is in", () => {
    const p = plan({ today: MON, centers, jobs: [job("A", "2026-12-18", [op("a1", "saw", 4)], { notBefore: "2026-12-17" }), job("B", "2026-12-30", [op("b1", "saw", 4)])] });
    expect(p.slots.a1.startOn).toBe("2026-12-17");
    expect(p.slots.a1.after).toBe("start");
    // B does not wait behind a job that is not there yet.
    expect(p.slots.b1.start).toBe(0);
    // A step can wait for a part of its own: the saw runs today, the mill not before Thursday.
    const part = plan({ today: MON, centers, jobs: [job("P", null, [op("p1", "saw", 4), op("p2", "mill", 4, { notBefore: "2026-12-17" }), op("p3", "insp", 1)])] });
    expect([part.slots.p1.startOn, part.slots.p2.startOn, part.slots.p2.after, part.slots.p3.after]).toEqual([MON, "2026-12-17", "start", "step"]);
    // A job with nothing left to do is finished today, or on the day it may start.
    const none = plan({ today: MON, centers, jobs: [job("N", null, []), job("H", null, [], { notBefore: "2026-12-19" })] });
    expect([none.jobs.N.finishOn, none.jobs.H.finishOn]).toEqual([MON, "2026-12-21"]);
  });

  it("a step with no work center takes its hours at eight a day without queueing", () => {
    const p = plan({ today: MON, centers, jobs: [job("A", null, [op("a1", null, 12)]), job("B", null, [op("b1", "gone", 4)])] });
    expect(p.slots.a1.endOn).toBe("2026-12-15");
    expect(p.slots.b1.end).toBe(0.5);
  });
});

/**
 * The same shop run forward in small steps of time, written with no shared
 * arithmetic: each work center works on one step at a time and, when it is
 * free, takes the highest step in its queue that has arrived.
 */
function runForward(jobs: PlanJob[], cs: typeof centers) {
  const TICK = 1 / 96;
  const left = new Map<string, number>();
  const doneAt = new Map<string, number>();
  const arrive = new Map<string, number>();
  for (const j of jobs) j.ops.forEach((o, i) => (left.set(o.id, o.hours), i === 0 && arrive.set(o.id, 0)));
  const queue = new Map(cs.map((c) => [c.id, queueOrder(jobs.flatMap((j) => j.ops.map((o, i) => ({ op: o, job: j, i }))).filter((s) => s.op.centerId === c.id)).map((s) => s.op.id)]));
  const busy = new Map<string, string | null>();
  for (let step = 0; step < 96 * 400 && doneAt.size < left.size; step++) {
    const t = step * TICK;
    for (const c of cs) {
      let cur = busy.get(c.id) ?? null;
      if (!cur) cur = queue.get(c.id)!.find((id) => !doneAt.has(id) && (arrive.get(id) ?? Infinity) <= t + 1e-9) ?? null;
      if (!cur) continue;
      busy.set(c.id, cur);
      const rest = left.get(cur)! - c.hoursPerDay * TICK;
      left.set(cur, rest);
      if (rest <= 1e-9) {
        doneAt.set(cur, t + TICK);
        busy.set(c.id, null);
        for (const j of jobs) {
          const i = j.ops.findIndex((o) => o.id === cur);
          if (i >= 0 && j.ops[i + 1]) arrive.set(j.ops[i + 1].id, t + TICK);
        }
      }
    }
  }
  return new Map(jobs.map((j) => [j.id, Math.max(0, Math.ceil(Math.max(...j.ops.map((o) => doneAt.get(o.id) ?? 0)) - 1e-6) - 1)]));
}

describe("the plan against the shop run forward", () => {
  it("promises a finish within a day of when each job really finishes", () => {
    // Thirty jobs of two to four steps over three work centers, sizes and due dates from a fixed sequence.
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);
    const ids = ["saw", "mill", "insp"];
    const jobs: PlanJob[] = Array.from({ length: 30 }, (_, n) => {
      const steps = 2 + Math.floor(rnd() * 3);
      return job(
        `J${String(n).padStart(2, "0")}`,
        plusDays(MON, 3 + Math.floor(rnd() * 25)),
        Array.from({ length: steps }, (_, i) => op(`J${n}.${i}`, ids[(n + i) % 3], 1 + Math.round(rnd() * 11))),
      );
    });
    const p = plan({ today: MON, centers, jobs });
    const real = runForward(jobs, centers);
    // Count Monday to Friday from the plan's first day.
    const workday = (d: string) => workingDaysBetween(cleanCalendar(null), MON, d);
    let worst = 0;
    for (const j of jobs) worst = Math.max(worst, Math.abs(workday(p.jobs[j.id].finishOn) - real.get(j.id)!));
    expect(worst).toBeLessThanOrEqual(1);
    // Every step has a slot, no work center runs two steps at once, and no step starts before the one before it ends.
    for (const j of jobs) j.ops.forEach((o, i) => i > 0 && expect(p.slots[o.id].start).toBeGreaterThanOrEqual(p.slots[j.ops[i - 1].id].end - 1e-9));
    for (const c of centers) {
      const run = p.order[c.id].map((id) => p.slots[id]);
      run.forEach((s, i) => i > 0 && expect(s.start).toBeGreaterThanOrEqual(run[i - 1].end - 1e-9));
    }
  });
});
