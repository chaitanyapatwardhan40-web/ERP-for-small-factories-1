import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { databaseUrl, isDemo } from "@/lib/env";
import { recordCheck } from "@/modules/ops/status";

export const dynamic = "force-dynamic";

/** Last minute this server wrote down that it answered: one row a minute is enough for the uptime history. */
let lastRecorded = 0;

/**
 * The address an uptime monitor calls every few minutes. Each answer with the
 * database working is written down once a minute, and the status page shows
 * the uptime from those.
 */
export async function GET() {
  const started = Date.now();
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    const ms = Date.now() - started;
    if (!isDemo() && started - lastRecorded >= 60_000) {
      lastRecorded = started;
      await recordCheck(db, "health", true, ms).catch(() => null);
    }
    return Response.json({ ok: true, db: databaseUrl() ? "postgres" : isDemo() ? "demo" : "embedded", ms });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
