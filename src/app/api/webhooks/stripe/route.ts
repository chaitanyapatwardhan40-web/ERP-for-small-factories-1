import { getDb } from "@/lib/db";
import { handleStripeEvent, verifyStripeSignature, type StripeEvent } from "@/modules/payments/stripe";
import { handleBillingEvent, isBillingEvent } from "@/modules/billing/service";

export const dynamic = "force-dynamic";

/**
 * Kitwise's own Stripe account calls here about a company's subscription (its
 * version, trial and payments stay in step). A company's customers pay into
 * the company's own account, which calls /api/webhooks/stripe/<key>; a pay
 * link made before that (on the site's key) is still recorded here.
 */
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
    // A subscription event reads the subscription back from Stripe, so it runs outside a transaction.
    const result = isBillingEvent(event as never) ? await handleBillingEvent(db, event as never) : await db.transaction((tx) => handleStripeEvent(tx, event));
    return Response.json(result);
  } catch (e) {
    // Stripe retries on a 500; a bad payment is better retried than lost.
    return new Response(e instanceof Error ? e.message : "Failed", { status: 500 });
  }
}
