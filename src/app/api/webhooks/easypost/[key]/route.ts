import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { inboundEvents } from "@/lib/db/schema";
import { integrationByHookKey } from "@/modules/integrations/service";
import { verifyEasypostSignature } from "@/modules/labels/easypost";
import { applyTracking, type TrackerUpdate } from "@/modules/labels/service";
import { fenced } from "@/lib/db/fence";

export const dynamic = "force-dynamic";

/**
 * EasyPost calls here when a package is scanned. The address carries a random
 * key that says which company; the signature proves it was EasyPost. Each
 * event is applied once however often it is retried.
 */
export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const body = await req.text();
  const db = await getDb();
  const conn = await integrationByHookKey(db, "easypost", key);
  if (!conn) return new Response("Unknown address", { status: 404 });
  if (!verifyEasypostSignature(req.headers.get("x-hmac-signature"), body, conn.secrets?.webhookSecret)) return new Response("Bad signature", { status: 400 });
  let event: { id?: string; description?: string; result?: TrackerUpdate & { object?: string } };
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Bad body", { status: 400 });
  }
  const topic = event.description ?? "unknown";
  const eventId = event.id ?? `${topic}:${event.result?.tracking_code ?? ""}:${event.result?.updated_at ?? ""}`;
  const result = await fenced(db, conn.orgId, async (tx) => {
    const [fresh] = await tx.insert(inboundEvents).values({ orgId: conn.orgId, provider: "easypost", eventId, topic, status: "done" }).onConflictDoNothing().returning();
    if (!fresh) return { duplicate: true };
    if (!topic.startsWith("tracker.") || !event.result) {
      await tx.update(inboundEvents).set({ status: "skipped", note: "Not a tracking update" }).where(eq(inboundEvents.id, fresh.id));
      return { skipped: true };
    }
    const shipmentId = await applyTracking(tx, conn.orgId, event.result);
    await tx
      .update(inboundEvents)
      .set(shipmentId ? { refType: "shipment", refId: shipmentId, note: event.result.status ?? null } : { status: "skipped", note: "No label with that tracking number" })
      .where(eq(inboundEvents.id, fresh.id));
    return { shipmentId };
  });
  return Response.json({ ok: true, ...result });
}
