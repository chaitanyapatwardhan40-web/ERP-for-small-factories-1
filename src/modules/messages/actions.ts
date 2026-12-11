"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { formObject, optStr, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { appUrl, sendDocument, DOC_KINDS, type DocKind } from "./service";
import { createPayLink } from "@/modules/payments/stripe";
import { sendDigest } from "@/modules/digest/service";
import { sendPaperwork } from "@/modules/trace/send";

const CAP: Record<DocKind, string> = {
  quote: "sales.edit",
  order: "sales.edit",
  po: "purchasing.edit",
  invoice: "sales.edit",
  statement: "sales.edit",
};

/** Email a quote, acknowledgement, purchase order, invoice or statement. */
export async function sendDocumentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    const input = z
      .object({
        kind: z.enum(DOC_KINDS as [DocKind, ...DocKind[]]),
        id: reqStr,
        to: reqStr,
        cc: optStr,
        subject: optStr,
        intro: optStr,
        returnTo: optStr,
      })
      .parse(formObject(formData));
    assertCan(ctx, CAP[input.kind]);
    const db = await getDb();
    const res = await db.transaction((tx) =>
      sendDocument(tx, ctx, input.kind, input.id, {
        to: input.to,
        cc: input.cc,
        subject: input.subject,
        intro: input.intro,
      }),
    );
    if (input.returnTo) revalidatePath(input.returnTo);
    return {
      ok: res.sent ? `Sent to ${res.to}.` : `Kept for ${res.to}; email is not set up yet (add RESEND_API_KEY).`,
    };
  });
}

/** Email a shipment's certificate with the certs and inspection reports behind it. */
export async function sendPaperworkAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const input = z.object({ id: reqStr, to: reqStr, cc: optStr }).parse(formObject(formData));
    const db = await getDb();
    const res = await db.transaction((tx) => sendPaperwork(tx, ctx, input.id, { to: input.to, cc: input.cc }));
    revalidatePath(`/shipments/${input.id}`);
    return { ok: res.sent ? `Sent to ${res.to}.` : `Kept for ${res.to}; email is not set up yet (add RESEND_API_KEY).` };
  });
}

/** A card-payment link on an issued invoice. */
export async function createPayLinkAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "sales.edit");
    const id = String(formData.get("id") ?? "");
    const db = await getDb();
    const link = await createPayLink(db, ctx, id, fetch, appUrl());
    revalidatePath(`/invoices/${id}`);
    return { ok: `Pay link added for ${link.amount.toFixed(2)}.` };
  });
}

/** Who mail goes out as. */
export async function saveEmailSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z
      .object({
        fromName: optStr,
        fromEmail: optStr,
        replyTo: optStr,
        digestTo: optStr,
      })
      .parse(formObject(formData));
    for (const v of [input.fromEmail, input.replyTo, input.digestTo]) if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new Error(`"${v}" is not an email address.`);
    const db = await getDb();
    const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
    await db
      .update(orgs)
      .set({
        settings: {
          ...org.settings,
          email: {
            fromName: input.fromName || undefined,
            fromEmail: input.fromEmail || undefined,
            replyTo: input.replyTo || undefined,
          },
          digest: { to: input.digestTo || undefined },
        },
        updatedAt: new Date(),
      })
      .where(eq(orgs.id, ctx.orgId));
    revalidatePath("/settings");
    return { ok: "Saved." };
  });
}

/** This week's digest, now, to the digest address or the signed-in person. */
export async function sendDigestNowAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const to = String(formData.get("to") ?? "") || undefined;
    const db = await getDb();
    const res = await sendDigest(db, ctx.orgId, ctx.userId, to || ctx.session.user.email);
    revalidatePath("/settings");
    return {
      ok: res.sent ? `Sent to ${res.to}.` : `Kept for ${res.to}; email is not set up yet (add RESEND_API_KEY).`,
    };
  });
}
