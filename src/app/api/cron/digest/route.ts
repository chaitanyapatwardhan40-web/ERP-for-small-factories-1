import { getDb } from "@/lib/db";
import { keepSamplesFresh } from "@/lib/db/sample-image";
import { isDemo, sharedSamples } from "@/lib/env";
import { runScheduled } from "@/modules/digest/service";
import { seamsHousekeeping } from "@/modules/api/hooks";
import { billingHousekeeping } from "@/modules/billing/service";
import { drillDue, restoreDrill, runBackup } from "@/modules/ops/backup";
import { recordCheck } from "@/modules/ops/status";
import { pruneAttempts } from "@/lib/auth/limits";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Runs every morning (vercel.json): the Monday digest and the scheduled views,
 * webhook retries, stock levels to a connected web shop, old call logs
 * cleared, the night's encrypted backup, who went live and the go-live
 * guarantee, old sign-in attempts cleared, the quarterly restore drill, and on
 * a shared demo database the night's put-back of the sample companies.
 * Vercel sends the CRON_SECRET; anyone else needs the same header.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization");
  if (!secret || given !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });
  if (isDemo()) return Response.json({ ok: true, skipped: "demo" });
  const db = await getDb();
  const failed = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });
  const samples = sharedSamples() ? await keepSamplesFresh(db) : null;
  // The backup goes first: whatever else fails or runs long, the night's copy is made.
  const backup = await runBackup(db).catch(failed);
  const billing = await billingHousekeeping(db).catch(failed);
  const result = await runScheduled(db).catch(failed);
  const seams = await seamsHousekeeping(db).catch(failed);
  await pruneAttempts(db).catch(() => null);
  await recordCheck(db, "cron").catch(() => null);
  // Last, as it takes longest: each quarter the newest backup is restored into a scratch database and checked.
  const drill = "ok" in backup && backup.ok && (await drillDue(db)) ? await restoreDrill(db).catch(failed) : null;
  return Response.json({ ok: true, samples, ...result, seams, billing, backup, drill });
}
