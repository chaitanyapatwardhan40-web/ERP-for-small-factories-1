import { getDb } from "@/lib/db";
import { isDemo } from "@/lib/env";
import { runScheduled } from "@/modules/digest/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Runs every morning (vercel.json): the Monday digest and the scheduled views.
 * Vercel sends the CRON_SECRET; anyone else needs the same header.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization");
  if (!secret || given !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });
  if (isDemo()) return Response.json({ ok: true, skipped: "demo" });
  const db = await getDb();
  const result = await runScheduled(db);
  return Response.json({ ok: true, ...result });
}
