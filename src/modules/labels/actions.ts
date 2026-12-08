"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { bool, errorMessage, formObject, optStr, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { buyLabel, connectEasypost, disconnectEasypost, notifyShipped, quoteLabel, voidLabel, type LabelMode, type LabelRate, type Parcel } from "./service";
import { orgs } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

export type LabelQuoteState = { error?: string; rates?: LabelRate[]; providerShipmentId?: string | null; parcel?: Parcel; note?: string; mode?: LabelMode } | undefined;

const parcelSchema = z.object({
  weightLb: z.coerce.number().positive("Give the package's weight"),
  length: z.coerce.number().min(0).default(0),
  width: z.coerce.number().min(0).default(0),
  height: z.coerce.number().min(0).default(0),
});

export async function quoteLabelAction(_prev: LabelQuoteState, formData: FormData): Promise<LabelQuoteState> {
  const raw = formObject(formData);
  const typed = parcelSchema.safeParse(raw);
  // On an error the box keeps what was typed, so fixing the address and asking again needs no retyping.
  const kept = typed.success ? typed.data : _prev?.parcel;
  try {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const shipmentId = reqStr.parse(raw.shipmentId);
    const parcel = parcelSchema.parse(raw);
    const db = await getDb();
    const q = await quoteLabel(db, ctx, shipmentId, parcel);
    return { ...q, parcel };
  } catch (e) {
    if (e instanceof z.ZodError) return { error: e.issues[0]?.message ?? "Check the parcel", parcel: kept };
    return { error: errorMessage(e), parcel: kept };
  }
}

export async function buyLabelAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const raw = formObject(formData);
    const input = z.object({ shipmentId: reqStr, providerShipmentId: optStr, rateId: z.string({ message: "Pick a price" }).min(1, "Pick a price"), chargeCustomer: bool.optional(), notifyCustomer: bool.optional() }).parse(raw);
    const parcel = parcelSchema.parse(raw);
    const db = await getDb();
    await buyLabel(db, ctx, { ...input, parcel });
    await notifyShipped(db, ctx, input.shipmentId).catch(() => null);
    revalidatePath(`/shipments/${input.shipmentId}`);
    redirect(`/shipments/${input.shipmentId}`);
  });
}

export async function voidLabelAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "inventory.edit");
    const { labelId, shipmentId } = z.object({ labelId: reqStr, shipmentId: reqStr }).parse(formObject(formData));
    const db = await getDb();
    // No transaction around it: voidLabel asks the carrier first, then writes in one transaction.
    const r = await voidLabel(db, ctx, labelId);
    revalidatePath(`/shipments/${shipmentId}`);
    return { ok: r.status === "requested" ? "Void asked for: the carrier refunds the label in a few days." : "Label voided; its cost is off the books." };
  });
}

export async function connectEasypostAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const { apiKey } = z.object({ apiKey: reqStr }).parse(formObject(formData));
    const db = await getDb();
    const conn = await connectEasypost(db, ctx, apiKey);
    revalidatePath("/settings/connections");
    const note = (conn.config as { webhookNote?: string | null }).webhookNote;
    return { ok: note ? `EasyPost is connected. ${note}` : "EasyPost is connected: labels can be bought from any shipment, and tracking updates come back on their own." };
  });
}

export async function disconnectEasypostAction() {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const db = await getDb();
  await disconnectEasypost(db, ctx);
  revalidatePath("/settings/connections");
}

export async function saveLabelDefaultsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z
      .object({ length: z.coerce.number().min(0).max(108), width: z.coerce.number().min(0).max(108), height: z.coerce.number().min(0).max(108), chargeCustomer: bool.optional() })
      .parse(formObject(formData));
    const db = await getDb();
    const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
    await db
      .update(orgs)
      .set({ settings: { ...org.settings, labels: { box: { length: input.length, width: input.width, height: input.height }, chargeCustomer: input.chargeCustomer ?? false } }, updatedAt: new Date() })
      .where(eq(orgs.id, ctx.orgId));
    revalidatePath("/settings/connections");
    return { ok: "Saved." };
  });
}
