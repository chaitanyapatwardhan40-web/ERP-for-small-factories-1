/**
 * The demo image is a photograph of the sample companies on the day it was
 * built. Left alone it goes stale: yesterday's sales are empty, every order is
 * overdue, nobody has logged an hour this week. When demo mode loads the image
 * every date and timestamp is moved forward by the number of whole days since
 * the build, so the demo always reads as if it were built this morning.
 */
import { sql } from "drizzle-orm";
import { today } from "@/lib/money";
import type { DbOrTx } from "./index";

/** Tables whose dates define the calendar rather than record something that happened. */
const FIXED = new Set(["periods"]);
/** Rows about real people and real phones, not sample business: they keep their dates. */
const LIVE = new Set(["sessions", "devices", "auth_attempts", "password_resets", "status_checks", "status_incidents", "backups"]);

const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? (res as T[]) : ((res as { rows?: T[] }).rows ?? []));
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Whole days from one ISO date to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Move the sample data forward to `asOf`. Returns the number of days moved
 * (0 when the image is already current or carries no build date).
 *
 * With `only`, just those companies move (a shared database where other
 * companies hold real dates): their rows in every company table and their
 * company row. People, sessions and devices keep their dates.
 */
export async function rollForward(db: DbOrTx, asOf: string = today(), only?: string[]): Promise<number> {
  if (only && !only.length) return 0;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error("rollForward: bad date");
  if (only?.some((id) => !UUID.test(id))) throw new Error("rollForward: bad company id");
  const within = only ? `(${only.map((id) => `'${id}'`).join(", ")})` : null;
  const stamped = `settings->>'demoBuiltOn' is not null${within ? ` and id in ${within}` : ""}`;
  const [built] = rowsOf<{ day: string | null }>(await db.execute(sql.raw(`select min(settings->>'demoBuiltOn') as day from orgs where ${stamped}`)));
  if (!built?.day || !/^\d{4}-\d{2}-\d{2}$/.test(built.day)) return 0;
  const days = daysBetween(built.day, asOf);
  if (days < 1) return 0;

  const columns = rowsOf<{ table_name: string; column_name: string; data_type: string }>(
    await db.execute(sql`
      select c.table_name, c.column_name, c.data_type
      from information_schema.columns c
      join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
        and c.data_type in ('date', 'timestamp with time zone', 'timestamp without time zone')
      order by c.table_name, c.ordinal_position`),
  );
  const scoped = new Set(
    rowsOf<{ table_name: string }>(await db.execute(sql`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'org_id'`)).map((r) => r.table_name),
  );
  /** Which rows of a table move: all of them, or only the chosen companies'. Null leaves the table alone. */
  const whereFor = (table: string): string | null => {
    if (!within) return "";
    if (table === "orgs") return ` where id in ${within}`;
    return scoped.has(table) && !LIVE.has(table) ? ` where org_id in ${within}` : null;
  };
  const byTable = new Map<string, { sets: string[]; stamps: string[] }>();
  for (const c of columns) {
    if (FIXED.has(c.table_name) || whereFor(c.table_name) === null) continue;
    const col = ident(c.column_name);
    const entry = byTable.get(c.table_name) ?? { sets: [], stamps: [] };
    entry.sets.push(c.data_type === "date" ? `${col} = ${col} + ${days}` : `${col} = ${col} + interval '${days} days'`);
    if (c.data_type !== "date" && (c.column_name === "created_at" || c.column_name === "updated_at")) entry.stamps.push(col);
    byTable.set(c.table_name, entry);
  }
  for (const [table, { sets }] of byTable) await db.execute(sql.raw(`update ${ident(table)} set ${sets.join(", ")}${whereFor(table)}`));

  // Whole days keep the time of day, so records made late on the day the
  // image was built now look as if they happen later today. Pull creation and
  // edit times back by that much, all together, so nothing is dated ahead of
  // the clock and new work sorts above the sample's.
  const timed = [...byTable].filter(([, e]) => e.stamps.length);
  if (timed.length) {
    const parts = timed.flatMap(([table, e]) => e.stamps.map((c) => `select max(${c}) as m from ${ident(table)}${whereFor(table)}`));
    const [ahead] = rowsOf<{ s: number | null }>(await db.execute(sql.raw(`select ceil(extract(epoch from (max(m) - now())))::int as s from (${parts.join(" union all ")}) x`)));
    const secs = Number(ahead?.s ?? 0);
    if (secs > 0) {
      for (const [table, e] of timed) {
        await db.execute(sql.raw(`update ${ident(table)} set ${e.stamps.map((c) => `${c} = ${c} - interval '${secs + 1} seconds'`).join(", ")}${whereFor(table)}`));
      }
    }
  }
  await db.execute(sql.raw(`update orgs set settings = jsonb_set(settings, '{demoBuiltOn}', to_jsonb('${asOf}'::text)) where ${stamped}`));
  return days;
}
