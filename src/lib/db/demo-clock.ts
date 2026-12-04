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

const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? (res as T[]) : ((res as { rows?: T[] }).rows ?? []));
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Whole days from one ISO date to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Move the sample data forward to `asOf`. Returns the number of days moved
 * (0 when the image is already current or carries no build date).
 */
export async function rollForward(db: DbOrTx, asOf: string = today()): Promise<number> {
  const [built] = rowsOf<{ day: string | null }>(await db.execute(sql`select min(settings->>'demoBuiltOn') as day from orgs where settings->>'demoBuiltOn' is not null`));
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
  const byTable = new Map<string, string[]>();
  for (const c of columns) {
    if (FIXED.has(c.table_name)) continue;
    const col = ident(c.column_name);
    const moved = c.data_type === "date" ? `${col} = ${col} + ${days}` : `${col} = ${col} + interval '${days} days'`;
    byTable.set(c.table_name, [...(byTable.get(c.table_name) ?? []), moved]);
  }
  for (const [table, sets] of byTable) await db.execute(sql.raw(`update ${ident(table)} set ${sets.join(", ")}`));
  await db.execute(sql`update orgs set settings = jsonb_set(settings, '{demoBuiltOn}', to_jsonb(${asOf}::text)) where settings->>'demoBuiltOn' is not null`);
  return days;
}
