"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { bool, errorMessage, formObject, optDate, optStr, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { PORTAL_COOKIE } from "./token";
import { officePortalLink, portalAddresses, portalCookieFor, portalWho, redeemPortalLink, requestPortalLinks, submitPortalPo } from "./service";
import { accessFor } from "@/modules/billing/access";
import { fenced } from "@/lib/db/fence";
import { later } from "@/lib/later";
import { readPortalPo } from "@/modules/reading/service";

async function setPortalCookie(value: string, expires: Date) {
  (await cookies()).set(PORTAL_COOKIE, value, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", expires });
}

export async function requestPortalLinkAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const email = String(formData.get("email") ?? "");
    const db = await getDb();
    await requestPortalLinks(db, email);
    return { ok: `If ${email.trim()} is on file with a company that uses this portal, a sign-in link is on its way. It works once, for an hour.` };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** The button on the page a link opens: only a person pressing it uses the link, not a mail scanner following it. */
export async function redeemPortalLinkAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const db = await getDb();
  const who = await redeemPortalLink(db, token);
  if (!who) redirect("/portal?expired=1");
  const c = portalCookieFor(who);
  await setPortalCookie(c.value, c.expires);
  redirect("/portal");
}

export async function portalSignOutAction() {
  (await cookies()).delete(PORTAL_COOKIE);
  redirect("/portal");
}

export async function uploadPortalPoAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const db = await getDb();
    const who = await portalWho(db, (await cookies()).get(PORTAL_COOKIE)?.value);
    if (!who) redirect("/portal");
    if (who.preview) return { error: "This is the office's preview of the portal: customers send their POs here." };
    const input = z.object({ poNumber: reqStr, neededBy: optDate, note: optStr }).parse(formObject(formData));
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "Attach the purchase order." };
    if ((await accessFor(db, who.orgId)).state === "locked") return { error: "POs cannot be sent here right now. Email it to the company instead." };
    const data = Buffer.from(await file.arrayBuffer());
    const order = await fenced(db, who.orgId, (tx) => submitPortalPo(tx, who, { poNumber: input.poNumber, neededBy: input.neededBy ?? null, note: input.note ?? null, file: { name: file.name, type: file.type, data } }));
    // Read once the customer has their answer: the office finds the draft's lines proposed.
    later(() => readPortalPo(db, who, order.id, { name: file.name, type: file.type, data }, order.stored));
    revalidatePath("/portal");
    return { ok: `Thank you. PO ${input.poNumber} is with us as order ${order.number}; we will confirm it shortly.` };
  });
}

export async function officePortalLinkAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const { customerId, email } = z.object({ customerId: reqStr, email: reqStr }).parse(formObject(formData));
    const db = await getDb();
    const link = await officePortalLink(db, ctx, customerId, email);
    return { ok: `Sign-in link for ${email}, good once within 7 days: ${link.url}` };
  });
}

/** The office sees the portal as this customer does, in this browser. */
export async function officePortalPreviewAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "master.edit");
  const customerId = String(formData.get("customerId") ?? "");
  const db = await getDb();
  const [first] = await portalAddresses(db, ctx.orgId, customerId);
  const c = portalCookieFor({ orgId: ctx.orgId, customerId, email: first ?? ctx.session.user.email, preview: true });
  await setPortalCookie(c.value, c.expires);
  redirect("/portal");
}

export async function savePortalSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const { enabled } = z.object({ enabled: bool.optional() }).parse(formObject(formData));
    const db = await getDb();
    const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
    await db
      .update(orgs)
      .set({ settings: { ...org.settings, portal: { enabled: !!enabled } }, updatedAt: new Date() })
      .where(eq(orgs.id, ctx.orgId));
    revalidatePath("/settings/connections");
    return { ok: enabled ? "The portal is on: customers sign in with a link sent to their email." : "The portal is off." };
  });
}
