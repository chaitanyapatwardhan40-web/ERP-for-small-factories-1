import { getDb } from "@/lib/db";
import { keepSamplesFresh } from "@/lib/db/sample-image";
import { isDemo, sharedSamples } from "@/lib/env";
import { runScheduled } from "@/modules/digest/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Runs every morning (vercel.json): the Monday digest and the scheduled views,
 * and on a shared demo database the night's put-back of the sample companies.
 * Vercel sends the CRON_SECRET; anyone else needs the same header.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization");
  if (!secret || given !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });
  if (isDemo()) return Response.json({ ok: true, skipped: "demo" });
  const db = await getDb();
  const samples = sharedSamples() ? await keepSamplesFresh(db) : null;
  const result = await runScheduled(db);
  return Response.json({ ok: true, samples, ...result });
}
