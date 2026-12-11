import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { auditLog, customers, employees, users } from "@/lib/db/schema";
import { seedDemo } from "@/lib/db/seed";
import { demoUsers, seedServices } from "@/lib/db/fixtures/older-trades";
import { addDays, today } from "@/lib/money";
import { createProject, logTime, toggleTask } from "@/modules/projects/service";
import { interpret } from "@/modules/assistant/service";
import { buildDigest } from "@/modules/digest/service";
import { dismissFlag, flagsFor, type Flag } from "./service";

/**
 * Checkpoint 8: flags on Today, each naming its evidence: a PO likely late
 * from the vendor's history, a job running over its hours, a customer paying
 * more slowly, a part about to run out. Checkpoint 11 adds a job the schedule
 * puts past its due date.
 */
let db: Db;
const org: Record<string, string> = {};
let userId = "";
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const kinds = (f: Flag[]) => new Set(f.map((x) => x.kind));

beforeAll(async () => {
  db = await createTestDb();
  await seedDemo(db);
  for (const o of rows<{ id: string; t: string }>(await db.execute(sql`select id, settings->>'businessType' t from orgs`))) org[o.t] = o.id;
  // A contractor beside the two shops, for the project flags.
  org.services = (await seedServices(db, await demoUsers(db))).id;
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, "owner@kitwise.demo"));
  userId = u.id;
}, 600_000);

describe("flags", () => {
  it("finds each kind in the sample companies, with the numbers it rests on", async () => {
    const trade = await flagsFor(db, org.machining);
    expect(kinds(trade)).toEqual(new Set(["slow_payer", "po_late", "going_short", "job_cost", "job_late"]));
    const slow = trade.find((f) => f.kind === "slow_payer")!;
    expect(slow.title).toMatch(/is paying more slowly$/);
    expect(slow.evidence).toMatch(/usually pay in \d+ days|took \d+ days to pay on average, against \d+ before/);
    expect(slow.evidence).toMatch(/\$[\d,.]+ is open/);
    const late = trade.find((f) => f.kind === "po_late")!;
    expect(late.evidence).toMatch(/delivered (all of its last \d+|\d+ of its last \d+) orders late, by \d+ days? on average\. PO-\d+ is due .+: plan for about /);
    const short = trade.filter((f) => f.kind === "going_short");
    expect(short.length).toBeGreaterThan(0);
    expect(short.length).toBeLessThanOrEqual(3);
    for (const f of short) expect(f.evidence).toMatch(/on hand, using about .+ a day \(.+ in the last 4 weeks\)\. .+ takes \d+ days?, and .+\. It is not on the buy list/);
    // The pump shafts are still at the passivator the day after they are due: the schedule says how late, and what is left.
    const missed = trade.filter((f) => f.kind === "job_late");
    expect(missed).toHaveLength(1);
    expect(missed[0].title).toMatch(/^WO-\d+ \(BW-7702\) will be \d+ days late$/);
    expect(missed[0].evidence).toMatch(/^Due \w+, \w+ \d+ for Brightwater Pumps; as scheduled it is done \w+, \w+ \d+\. What is left: at Great Lakes Anodizing until \w+, \w+ \d+ · Inspect \w+, \w+ \d+\.$/);
    expect(missed[0].at).toBeGreaterThan(0);
    // One of each kind comes first, so one kind cannot fill the card.
    expect(new Set(trade.slice(0, 5).map((f) => f.kind)).size).toBe(5);
    expect(trade.find((f) => f.kind === "slow_payer")!.title).toBe("Halvorsen Ag Equipment is paying more slowly");

    const make = await flagsFor(db, org.manufacturer);
    const job = make.find((f) => f.kind === "job_cost")!;
    expect(job.title).toMatch(/^WO-\d+ \(.+\) is running over its hours$/);
    expect(job.evidence).toMatch(/1 step done in [\d.]+ h against [\d.]+ h planned\. That is about \$[\d,.]+ over so far: the job now comes to \$[\d,.]+ against \$[\d,.]+ estimated \(\+\d+%\), a margin of \d+% instead of \d+%/);
    expect(make.some((f) => f.kind === "po_late" && /all of its last 4 orders/.test(f.evidence))).toBe(true);
    // The kitting shop's two oldest jobs are past their dates.
    expect(make.filter((f) => f.kind === "job_late")).toHaveLength(2);
  }, 60_000);

  it("puts a flag aside for two weeks, and shows it again after if it still holds", async () => {
    const before = await flagsFor(db, org.machining);
    const one = before[0];
    const until = await dismissFlag(db, { orgId: org.machining, userId }, one.key);
    expect(until).toBe(addDays(today(), 14));
    expect((await flagsFor(db, org.machining)).some((f) => f.key === one.key)).toBe(false);
    expect((await flagsFor(db, org.machining, { all: true })).some((f) => f.key === one.key)).toBe(true);
    // Put aside twice: the later date stands, and there is still one row.
    await dismissFlag(db, { orgId: org.machining, userId }, one.key, 20);
    expect(rows<{ n: number }>(await db.execute(sql`select count(*)::int n from flag_dismissals where key = ${one.key}`))[0].n).toBe(1);
    // Three weeks on it is back, if it still holds then.
    const later = await flagsFor(db, org.machining, { asOf: addDays(today(), 21) });
    expect(later.some((f) => f.key === one.key) || !(await flagsFor(db, org.machining, { asOf: addDays(today(), 21), all: true })).some((f) => f.key === one.key)).toBe(true);
    const [log] = await db.select().from(auditLog).where(and(eq(auditLog.orgId, org.machining), eq(auditLog.action, "flag.dismiss")));
    expect(log.data).toMatchObject({ key: one.key });
    await expect(dismissFlag(db, { orgId: org.machining, userId }, "anything:else")).rejects.toThrow();
  }, 60_000);

  it("flags a project with no task estimates when its hours go faster than its tasks", async () => {
    const [c] = await db.select().from(customers).where(eq(customers.orgId, org.services)).limit(1);
    const [emp] = await db.select().from(employees).where(eq(employees.orgId, org.services)).limit(1);
    const actor = { orgId: org.services, userId };
    const p = await createProject(db, actor, { name: "Warehouse lighting retrofit", customerId: c.id, billing: "fixed", budgetHours: 40, budgetAmount: 6000, tasks: [{ name: "Survey" }, { name: "Order fixtures" }, { name: "Install" }, { name: "Test and hand over" }] });
    for (let d = 5; d >= 1; d--) await logTime(db, actor, { projectId: p.id, employeeId: emp.id, workDate: addDays(today(), -d), hours: 6 });
    const tasks = rows<{ id: string }>(await db.execute(sql`select id from project_tasks where project_id = ${p.id} order by seq limit 1`));
    await toggleTask(db, actor, tasks[0].id);
    const all = await flagsFor(db, org.services, { all: true });
    const f = all.find((x) => x.key === `job_cost:${p.id}`)!;
    expect(f.title).toBe(`${p.number} Warehouse lighting retrofit is using its hours faster than its tasks get done`);
    expect(f.evidence).toBe("30 h of the 40 h budget used (75%), with 1 of 4 tasks done. It is a fixed price: hours past the budget come out of the margin.");
  }, 60_000);

  it("flags a project whose finished tasks took longer than estimated, counting all the time logged", async () => {
    const [c] = await db.select().from(customers).where(eq(customers.orgId, org.services)).limit(1);
    const [emp] = await db.select().from(employees).where(eq(employees.orgId, org.services)).limit(1);
    const actor = { orgId: org.services, userId };
    const p = await createProject(db, actor, { name: "Shop office rewire", customerId: c.id, budgetHours: 40, tasks: [{ name: "Demo and pull wire", estimatedHours: 10 }, { name: "Devices and fixtures", estimatedHours: 10 }, { name: "Panel and inspection", estimatedHours: 20 }] });
    const [first] = rows<{ id: string }>(await db.execute(sql`select id from project_tasks where project_id = ${p.id} order by seq limit 1`));
    await logTime(db, actor, { projectId: p.id, employeeId: emp.id, taskId: first.id, workDate: addDays(today(), -2), hours: 8 });
    await logTime(db, actor, { projectId: p.id, employeeId: emp.id, taskId: first.id, workDate: addDays(today(), -1), hours: 8 });
    // Time on no task still counts towards where the job ends up.
    await logTime(db, actor, { projectId: p.id, employeeId: emp.id, workDate: addDays(today(), -1), hours: 10 });
    await toggleTask(db, actor, first.id);
    const f = (await flagsFor(db, org.services)).find((x) => x.key === `job_cost:${p.id}`)!;
    expect(f.title).toBe(`${p.number} Shop office rewire is running over its hours`);
    expect(f.evidence).toBe("1 finished task took 16 h against 10 h estimated. With the tasks left taking what they were estimated at, it comes to about 56 h against the 40 h budgeted (+40%), billed by the hour: worth a word with the customer before the budget runs out.");
  }, 60_000);

  it("answers \"anything I should know\" with the same flags, and puts them in the Monday digest", async () => {
    const ctx = { orgId: org.manufacturer, userId, role: "owner", locked: false } as never;
    const r = await interpret(db, ctx, "Anything I should know?", { pathname: "/" });
    expect(r).toMatchObject({ type: "answer", title: expect.stringMatching(/^\d+ things? worth a look$/) });
    const flags = await flagsFor(db, org.manufacturer);
    expect((r as { rows: { label: string }[] }).rows.map((x) => x.label)).toEqual(flags.map((f) => f.title));
    const d = await buildDigest(db, org.manufacturer);
    const sec = d.sections.find((s) => s.title.startsWith("Worth a look"))!;
    expect(sec.lines[0]).toBe(`${flags[0].title}. ${flags[0].evidence}`);
    expect(d.text).toContain("Worth a look");
  }, 60_000);
});
