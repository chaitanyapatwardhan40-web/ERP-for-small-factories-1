"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { formObject, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { EDITIONS, EDITION_INFO } from "@/lib/editions";
import { changeEdition, portalUrl, setCancelAtPeriodEnd, startCheckout } from "./service";

const edition = z.object({ edition: z.enum(EDITIONS) });

/** Pay for a version: off to Stripe's Checkout page, back to Billing when done. */
export async function checkoutAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let url = "";
  const r = await withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "billing.manage");
    const input = edition.parse(formObject(formData));
    url = await startCheckout(await getDb(), ctx, input.edition);
    return undefined;
  });
  if (url) redirect(url);
  return r ?? { error: "Stripe did not answer. Try again." };
}

/** Change version: a switch during the trial, a price change with a subscription. */
export async function changeVersionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "billing.manage");
    const input = edition.parse(formObject(formData));
    const db = await getDb();
    const r = await changeEdition(db, ctx, input.edition);
    revalidatePath("/", "layout");
    return { ok: r.changed ? `Now on ${EDITION_INFO[input.edition].label}. What you use (Settings) switches its parts on.` : "Already on that version." };
  });
}

export async function cancelSubscriptionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "billing.manage");
    const cancel = String(formData.get("cancel") ?? "") === "1";
    await setCancelAtPeriodEnd(await getDb(), ctx, cancel);
    revalidatePath("/settings/billing");
    return { ok: cancel ? "Cancelled: the company stays open to the end of the period you paid for, then becomes read-only. Export everything stays open." : "The subscription carries on." };
  });
}

export async function cardPortalAction(): Promise<ActionState> {
  let url = "";
  const r = await withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "billing.manage");
    url = await portalUrl(await getDb(), ctx);
    return undefined;
  });
  if (url) redirect(url);
  return r ?? { error: "Stripe did not answer. Try again." };
}
