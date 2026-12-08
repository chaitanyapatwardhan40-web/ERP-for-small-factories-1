"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { formObject, optStr, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { VIEW_SCHEDULES } from "@/lib/db/schema";
import { sendView } from "@/modules/digest/service";
import { deleteView, saveView, updateView, viewHref } from "./service";

/** Save the list's current filters under a name; lands back on the list, on the saved view. */
export async function saveViewAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "views.edit");
    const input = z.object({ name: reqStr, kind: reqStr, params: reqStr, pin: optStr }).parse(formObject(formData));
    const params = JSON.parse(input.params) as Record<string, string>;
    const db = await getDb();
    const v = await saveView(db, ctx, {
      name: input.name,
      kind: input.kind,
      params,
      pinned: input.pin === "on",
    });
    revalidatePath("/");
    redirect(`${viewHref(v)}${viewHref(v).includes("?") ? "&" : "?"}view=${v.id}`);
  });
}

export async function pinViewAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "views.edit");
  const id = String(formData.get("id") ?? "");
  const pinned = String(formData.get("pinned") ?? "") === "1";
  const db = await getDb();
  await updateView(db, ctx, id, { pinned });
  revalidatePath("/");
  const back = String(formData.get("returnTo") ?? "/");
  revalidatePath(back.split("?")[0]);
  redirect(back);
}

export async function scheduleViewAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "views.edit");
  const id = String(formData.get("id") ?? "");
  const schedule = String(formData.get("schedule") ?? "none") as (typeof VIEW_SCHEDULES)[number];
  const emailTo = String(formData.get("emailTo") ?? "").trim() || ctx.session.user.email;
  const db = await getDb();
  await updateView(db, ctx, id, {
    schedule: VIEW_SCHEDULES.includes(schedule) ? schedule : "none",
    emailTo,
  });
  const back = String(formData.get("returnTo") ?? "/");
  revalidatePath(back.split("?")[0]);
  redirect(back);
}

export async function deleteViewAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "views.edit");
  const id = String(formData.get("id") ?? "");
  const db = await getDb();
  await deleteView(db, ctx, id);
  revalidatePath("/");
  const back = String(formData.get("returnTo") ?? "/");
  revalidatePath(back.split("?")[0]);
  redirect(back);
}

/** Email the view now, to its address or the signed-in person. */
export async function sendViewNowAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    const id = String(formData.get("id") ?? "");
    const db = await getDb();
    const [v] = await db.transaction(async (tx) => {
      const current = await updateView(tx, ctx, id, {});
      if (!current.emailTo) await updateView(tx, ctx, id, { emailTo: ctx.session.user.email });
      return [await sendView(tx, ctx.orgId, id)];
    });
    return {
      ok: v.sent ? `Sent to ${v.to}.` : `Kept for ${v.to}; email is not set up yet (add RESEND_API_KEY).`,
    };
  });
}
