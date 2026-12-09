import { getDb } from "@/lib/db";
import { fenced } from "@/lib/db/fence";
import { integrationByHookKey } from "@/modules/integrations/service";
import { handleStripeEvent, verifyStripeSignature, type StripeEvent } from "@/modules/payments/stripe";

export const dynamic = "force-dynamic";

/**
 * A company's own Stripe account calls here when a customer pays an invoice's
 * pay link. The random key in the address says which company; the signature,
 * with the secret Stripe gave when the webhook was made, proves it was Stripe.
 */
export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const body = await req.text();
  const db = await getDb();
  const conn = await integrationByHookKey(db, "stripe", key);
  if (!conn) return new Response("Unknown address", { status: 404 });
  if (!verifyStripeSignature(req.headers.get("stripe-signature"), body, conn.secrets?.webhookSecret)) return new Response("Bad signature", { status: 400 });
  let event: StripeEvent;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Bad body", { status: 400 });
  }
  try {
    const result = await fenced(db, conn.orgId, (tx) => handleStripeEvent(tx, event, fetch, conn.orgId));
    return Response.json(result);
  } catch (e) {
    // Stripe retries on a 500; a payment is better retried than lost.
    return new Response(e instanceof Error ? e.message : "Failed", { status: 500 });
  }
}
