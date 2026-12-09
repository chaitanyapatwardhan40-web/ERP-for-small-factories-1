import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { requireOrg } from "@/lib/tenancy";
import { finishCheckout, paymentsConfigured } from "@/modules/billing/service";

export const dynamic = "force-dynamic";

/**
 * Back from Stripe's Checkout: read the subscription now rather than wait for
 * the webhook, then show Billing, so the page, the banner and whether the
 * company is read-only are right on the first look.
 */
export async function GET(req: Request) {
  const ctx = await requireOrg();
  const id = new URL(req.url).searchParams.get("checkout");
  if (id && paymentsConfigured()) await finishCheckout(await getDb(), id, ctx.orgId).catch(() => null);
  redirect("/settings/billing");
}
