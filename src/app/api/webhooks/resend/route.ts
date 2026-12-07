import { getDb } from "@/lib/db";
import { applyProviderEvent } from "@/modules/messages/service";
import { statusForEvent, verifyResendSignature } from "@/modules/messages/provider";

export const dynamic = "force-dynamic";

/** Resend tells us what became of a message: sent, delivered, opened, bounced. */
export async function POST(req: Request) {
  const body = await req.text();
  const ok = verifyResendSignature({ id: req.headers.get("svix-id"), timestamp: req.headers.get("svix-timestamp"), signature: req.headers.get("svix-signature") }, body);
  if (!ok) return new Response("Bad signature", { status: 400 });
  let event: { type?: string; created_at?: string; data?: { email_id?: string } };
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Bad body", { status: 400 });
  }
  const status = statusForEvent(event.type ?? "");
  const id = event.data?.email_id;
  if (!status || !id) return Response.json({ ok: true, ignored: event.type });
  const db = await getDb();
  const found = await applyProviderEvent(db, id, status, event.created_at ? new Date(event.created_at) : new Date());
  return Response.json({ ok: true, found });
}
