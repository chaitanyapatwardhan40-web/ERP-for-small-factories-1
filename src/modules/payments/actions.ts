"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { formObject, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { connectStripe, disconnectStripe } from "./stripe";

export async function connectStripeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const { apiKey } = z.object({ apiKey: reqStr }).parse(formObject(formData));
    const db = await getDb();
    const conn = await connectStripe(db, ctx, apiKey);
    revalidatePath("/settings/connections");
    const note = (conn.config as { webhookNote?: string | null }).webhookNote;
    return { ok: note ? `Stripe is connected. ${note}` : "Stripe is connected: open invoices can take a pay link, and payments record themselves." };
  });
}

export async function disconnectStripeAction() {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const db = await getDb();
  await disconnectStripe(db, ctx);
  revalidatePath("/settings/connections");
}
