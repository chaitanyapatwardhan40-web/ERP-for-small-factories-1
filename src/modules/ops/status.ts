import { and, asc, desc, eq, gte, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { statusChecks, statusIncidents, INCIDENT_STATUSES } from "@/lib/db/schema";

/**
 * Uptime from checks: an uptime monitor (UptimeRobot, Better Stack and the
 * like) calls /api/health every few minutes, and each minute that answered is
 * one row. A ten-minute window with no answer, after checking started, counts
 * as down. Incidents are written by the operator.
 */
export const WINDOW_MINUTES = 10;

const minuteOf = (d: Date) => new Date(Math.floor(d.getTime() / 60_000) * 60_000);

export async function recordCheck(db: DbOrTx, source: string, ok = true, ms?: number, at = new Date()) {
  await db
    .insert(statusChecks)
    .values({ minute: minuteOf(at), ok, ms: ms ?? null, source: source.slice(0, 40) })
    .onConflictDoNothing();
}

export type UptimeDay = { day: string; windows: number; up: number; pct: number | null };

/** Uptime by day for the last `days`, from the first check on: null before checking started. */
export async function uptimeByDay(db: DbOrTx, days = 90, now = new Date()): Promise<{ since: Date | null; days: UptimeDay[]; pct: number | null }> {
  const from = new Date(now.getTime() - days * 86_400_000);
  const [first] = await db.select({ at: statusChecks.minute }).from(statusChecks).orderBy(asc(statusChecks.minute)).limit(1);
  const rows = await db
    .select({ w: sql<number>`floor(extract(epoch from ${statusChecks.minute}) / ${WINDOW_MINUTES * 60})::bigint` })
    .from(statusChecks)
    .where(and(gte(statusChecks.minute, from), eq(statusChecks.ok, true)))
    .groupBy(sql`1`);
  const upWindows = new Set(rows.map((r) => Number(r.w)));
  const since = first?.at ?? null;
  const out: UptimeDay[] = [];
  let allWin = 0;
  let allUp = 0;
  const span = WINDOW_MINUTES * 60_000;
  for (let i = days - 1; i >= 0; i--) {
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    const dayEnd = new Date(Math.min(dayStart.getTime() + 86_400_000, now.getTime()));
    const start = since ? new Date(Math.max(dayStart.getTime(), since.getTime())) : null;
    if (!start || start >= dayEnd) {
      out.push({ day: dayStart.toISOString().slice(0, 10), windows: 0, up: 0, pct: null });
      continue;
    }
    let windows = 0;
    let up = 0;
    for (let w = Math.floor(start.getTime() / span); w * span < dayEnd.getTime() - span; w++) {
      windows++;
      if (upWindows.has(w)) up++;
    }
    allWin += windows;
    allUp += up;
    out.push({ day: dayStart.toISOString().slice(0, 10), windows, up, pct: windows ? (up / windows) * 100 : null });
  }
  return { since, days: out, pct: allWin ? (allUp / allWin) * 100 : null };
}

export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export async function openIncident(db: DbOrTx, input: { title: string; impact: "minor" | "major"; text: string }) {
  const at = new Date();
  const [row] = await db
    .insert(statusIncidents)
    .values({ title: input.title.slice(0, 200), impact: input.impact, status: "investigating", startedAt: at, updates: [{ at: at.toISOString(), status: "investigating", text: input.text.slice(0, 2000) }] })
    .returning();
  return row;
}

export async function updateIncident(db: DbOrTx, id: string, input: { status: IncidentStatus; text: string }) {
  const [row] = await db.select().from(statusIncidents).where(eq(statusIncidents.id, id));
  if (!row) throw new Error("No such incident.");
  const at = new Date();
  await db
    .update(statusIncidents)
    .set({
      status: input.status,
      updates: [...row.updates, { at: at.toISOString(), status: input.status, text: input.text.slice(0, 2000) }],
      resolvedAt: input.status === "resolved" ? (row.resolvedAt ?? at) : null,
      updatedAt: at,
    })
    .where(eq(statusIncidents.id, id));
}

export async function incidents(db: DbOrTx, days = 90) {
  const from = new Date(Date.now() - days * 86_400_000);
  return db.select().from(statusIncidents).where(gte(statusIncidents.startedAt, from)).orderBy(desc(statusIncidents.startedAt));
}

export async function openIncidents(db: DbOrTx) {
  return db.select().from(statusIncidents).where(isNull(statusIncidents.resolvedAt)).orderBy(desc(statusIncidents.startedAt));
}
