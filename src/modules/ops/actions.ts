"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { memberships, users } from "@/lib/db/schema";
import { requireOperator } from "@/lib/operator";
import { endSessions } from "@/lib/auth/session";
import { audit } from "@/lib/audit";
import { formObject, optDate, optStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { EDITIONS } from "@/lib/editions";
import { operatorUpdate } from "@/modules/billing/service";
import { requestPasswordReset, temporaryPassword } from "@/modules/platform/signin";
import { INCIDENT_STATUSES } from "@/lib/db/schema";
import { openIncident, updateIncident } from "./status";
import { restoreDrill, runBackup } from "./backup";

/** The operator's controls for one company's billing. */
export async function operatorBillingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const op = await requireOperator();
    const raw = formObject(formData);
    const input = z
      .object({ orgId: z.string().uuid(), what: z.enum(["edition", "manual", "trial", "comp", "stripe", "guarantee", "note"]), edition: z.enum(EDITIONS).optional(), until: optDate, days: z.coerce.number().int().min(1).max(365).optional(), note: optStr })
      .parse(raw);
    const db = await getDb();
    const patch =
      input.what === "edition"
        ? { edition: input.edition }
        : input.what === "manual"
          ? { manual: { until: input.until ?? null } }
          : input.what === "stripe"
            ? { manual: null }
            : input.what === "trial"
              ? { trialDays: input.days ?? 14 }
              : input.what === "comp"
                ? { compUntil: input.until ?? null }
                : input.what === "guarantee"
                  ? { guarantee: true }
                  : { note: input.note ?? null };
    await operatorUpdate(db, op.user.id, input.orgId, patch);
    revalidatePath(`/operator/companies/${input.orgId}`);
    return { ok: "Saved." };
  });
}

/** Help for one person in a company: a reset link by email, a temporary password, or signing them out everywhere. */
export async function operatorPersonAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const op = await requireOperator();
    const input = z.object({ orgId: z.string().uuid(), userId: z.string().uuid(), what: z.enum(["reset", "temporary", "signout"]) }).parse(formObject(formData));
    const db = await getDb();
    const [m] = await db.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.orgId, input.orgId), eq(memberships.userId, input.userId)));
    if (!m) return { error: "That person is not in this company." };
    await audit(db, { orgId: input.orgId, userId: op.user.id, action: `operator.${input.what}`, entityType: "user", entityId: input.userId });
    if (input.what === "signout") {
      const n = await endSessions(input.userId);
      return { ok: `Signed out of ${n} place${n === 1 ? "" : "s"}.` };
    }
    if (input.what === "reset") {
      const r = await requestPasswordReset(db, m.email, "operator");
      return r.sent ? { ok: `A reset link went to ${m.email}.` } : { error: r.limited ? "Too many links for that address in the last hour." : "Email is not set up on this site: give a temporary password instead." };
    }
    const pw = await temporaryPassword(db, input.userId);
    return { ok: `Temporary password for ${m.email}: ${pw}  (shown once; they should change it in Settings).` };
  });
}

export async function openIncidentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    await requireOperator();
    const input = z.object({ title: z.string().trim().min(3), impact: z.enum(["minor", "major"]), text: z.string().trim().min(3) }).parse(formObject(formData));
    await openIncident(await getDb(), input);
    revalidatePath("/operator/status");
    revalidatePath("/status");
    return { ok: "Posted on the status page." };
  });
}

export async function updateIncidentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    await requireOperator();
    const input = z.object({ id: z.string().uuid(), status: z.enum(INCIDENT_STATUSES), text: z.string().trim().min(3) }).parse(formObject(formData));
    await updateIncident(await getDb(), input.id, input);
    revalidatePath("/operator/status");
    revalidatePath("/status");
    return { ok: "Updated." };
  });
}

export async function backupNowAction(): Promise<ActionState> {
  return withFormErrors(async () => {
    await requireOperator();
    const r = await runBackup(await getDb());
    revalidatePath("/operator/backups");
    return r.ok ? { ok: `Backed up ${r.rows} rows (${Math.round(r.bytes / 1024)} KB).` } : { error: `The backup failed: ${r.error}` };
  });
}

export async function restoreDrillAction(): Promise<ActionState> {
  return withFormErrors(async () => {
    await requireOperator();
    const r = await restoreDrill(await getDb());
    revalidatePath("/operator/backups");
    return r.ok ? { ok: `Restored in ${((r.ms ?? 0) / 1000).toFixed(1)} s. ${r.note}` } : { error: `The drill failed: ${r.note}` };
  });
}
