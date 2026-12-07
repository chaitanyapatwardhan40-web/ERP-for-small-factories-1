import { getDb } from "@/lib/db";
import { handleStripeEvent, verifyStripeSignature, type StripeEvent } from "@/modules/payments/stripe";

export const dynamic = "force-dynamic";

/** A card payment on an invoice's link: Stripe calls here, the payment posts itself. */
export async function POST(req: Request) {
  const body = await req.text();
  if (!verifyStripeSignature(req.headers.get("stripe-signature"), body)) return new Response("Bad signature", { status: 400 });
  let event: StripeEvent;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Bad body", { status: 400 });
  }
  const db = await getDb();
  try {
    const result = await db.transaction((tx) => handleStripeEvent(tx, event));
    return Response.json(result);
  } catch (e) {
    // Stripe retries on a 500; a bad payment is better retried than lost.
    return new Response(e instanceof Error ? e.message : "Failed", { status: 500 });
  }
}
