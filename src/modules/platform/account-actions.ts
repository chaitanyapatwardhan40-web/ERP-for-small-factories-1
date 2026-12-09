"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { memberships, orgs, sessions, users } from "@/lib/db/schema";
import { createSession, endSessions, getSession, requestOrigin } from "@/lib/auth/session";
import { verifyPassword } from "@/lib/auth/password";
import { assertCan, requireOrg } from "@/lib/tenancy";
import { audit } from "@/lib/audit";
import { formObject, withFormErrors } from "@/lib/forms";
import { safeNext } from "@/lib/next-path";
import { isDemo } from "@/lib/env";
import type { ActionState } from "@/components/ui/form";
import { orgsForUser } from "./service";
import {
  beginTotp,
  confirmTotp,
  disableTotp,
  newRecoveryCodesFor,
  PENDING_COOKIE,
  readPendingToken,
  requestPasswordReset,
  resetPassword,
  SignInError,
  twoFactorRequiredFor,
  verifySecondFactor,
} from "./signin";

export type CodesState = { error?: string; ok?: string; codes?: string[] } | undefined;

const fail = (e: unknown) => ({ error: e instanceof SignInError || e instanceof Error ? e.message : "Something went wrong." });

/** The second step of signing in: the six digits from the app, or a recovery code. */
export async function verifyCodeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const jar = await cookies();
  const pending = readPendingToken(jar.get(PENDING_COOKIE)?.value);
  if (!pending) redirect("/login");
  const db = await getDb();
  try {
    await verifySecondFactor(db, pending.userId, String(formData.get("code") ?? ""));
  } catch (e) {
    return fail(e);
  }
  jar.delete(PENDING_COOKIE);
  const mine = await orgsForUser(db, pending.userId);
  await createSession(pending.userId, mine[0]?.id ?? null);
  redirect(mine.length ? (safeNext(pending.next) ?? "/") : "/onboarding");
}

export async function forgotPasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const { email } = z.object({ email: z.string().email("Give the email you sign in with") }).parse(formObject(formData));
    const db = await getDb();
    const { ip } = await requestOrigin();
    const r = await requestPasswordReset(db, email, ip);
    if (r.limited) return { error: "Too many links asked for. Wait an hour, or ask the person who runs your Kitwise." };
    if (!process.env.RESEND_API_KEY) return { error: "Email is not set up on this site, so a link cannot be sent. Ask the person who runs your Kitwise for a temporary password." };
    return { ok: "If an account uses that address, a link to set a new password is on its way. It works once, for an hour." };
  });
}

export async function resetPasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const input = z.object({ token: z.string().min(10), password: z.string(), confirm: z.string() }).parse(formObject(formData));
    if (input.password !== input.confirm) return { error: "The two passwords do not match." };
    await resetPassword(await getDb(), input.token, input.password);
  } catch (e) {
    return fail(e);
  }
  redirect("/login?reset=1");
}

async function me() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (isDemo() || session.user.email.endsWith("@kitwise.demo")) throw new SignInError("The demo accounts are shared, so their sign-in stays as it is.");
  return session;
}

export async function beginTotpAction(): Promise<void> {
  const session = await getSession();
  if (!session || isDemo() || session.user.email.endsWith("@kitwise.demo")) redirect("/account/security");
  await beginTotp(await getDb(), session.user.id).catch(() => null);
  revalidatePath("/account/security");
}

export async function confirmTotpAction(_prev: CodesState, formData: FormData): Promise<CodesState> {
  try {
    const session = await me();
    const codes = await confirmTotp(await getDb(), session.user.id, String(formData.get("code") ?? ""), session.org?.id ?? null);
    // No revalidation here: the page would move on and take the recovery codes off the screen before they are written down.
    return { ok: "Two-factor sign-in is on.", codes };
  } catch (e) {
    return fail(e);
  }
}

async function checkPassword(userId: string, password: string) {
  const db = await getDb();
  const [u] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId));
  if (!u || !(await verifyPassword(password, u.hash))) throw new SignInError("Your password is not right.");
}

export async function disableTotpAction(_prev: CodesState, formData: FormData): Promise<CodesState> {
  try {
    const session = await me();
    await checkPassword(session.user.id, String(formData.get("password") ?? ""));
    const db = await getDb();
    if (await twoFactorRequiredFor(db, session.user.id)) throw new SignInError("A company you belong to asks everyone to use two-factor sign-in, so it stays on.");
    await disableTotp(db, session.user.id, session.org?.id ?? null);
    revalidatePath("/account/security");
    return { ok: "Two-factor sign-in is off." };
  } catch (e) {
    return fail(e);
  }
}

export async function newRecoveryCodesAction(_prev: CodesState, formData: FormData): Promise<CodesState> {
  try {
    const session = await me();
    await checkPassword(session.user.id, String(formData.get("password") ?? ""));
    const codes = await newRecoveryCodesFor(await getDb(), session.user.id);
    return { ok: "New recovery codes. The old ones no longer work.", codes };
  } catch (e) {
    return fail(e);
  }
}

/** Sign out one place this person is signed in (never someone else's). */
export async function endSessionAction(formData: FormData): Promise<void> {
  const session = await getSession();
  if (!session) redirect("/login");
  const id = String(formData.get("id") ?? "");
  const db = await getDb();
  await db.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, session.user.id)));
  revalidatePath("/account/security");
}

export async function endOtherSessionsAction(): Promise<void> {
  const session = await getSession();
  if (!session) redirect("/login");
  await endSessions(session.user.id, { except: session.id });
  revalidatePath("/account/security");
}

/** The owner asks everyone in the company to use two-factor sign-in. */
export async function requireTwoFactorAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const on = formData.get("required") === "on";
    if (on && !ctx.session.user.twoFactor) return { error: "Turn two-factor sign-in on for yourself first (Your sign-in), so you are not shut out." };
    const db = await getDb();
    const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
    await db
      .update(orgs)
      .set({ settings: { ...(org?.settings ?? {}), security: { ...(org?.settings.security ?? {}), requireTwoFactor: on } }, updatedAt: new Date() })
      .where(eq(orgs.id, ctx.orgId));
    await audit(db, { ...ctx, action: "org.security", entityType: "org", entityId: ctx.orgId, data: { requireTwoFactor: on } });
    revalidatePath("/settings");
    return { ok: on ? "Everyone now signs in with a code from an authenticator app; people without one set it up when they next sign in." : "Two-factor sign-in is each person's choice again." };
  });
}

/** The owner signs a person in the company out everywhere: a lost laptop, someone leaving. */
export async function signMemberOutAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const userId = String(formData.get("userId") ?? "");
    const db = await getDb();
    const [m] = await db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.orgId, ctx.orgId), eq(memberships.userId, userId)));
    if (!m) return { error: "That person is not in this company." };
    const n = await endSessions(userId, userId === ctx.userId ? { except: ctx.session.id } : {});
    await audit(db, { ...ctx, action: "member.signout", entityType: "user", entityId: userId, data: { sessions: n } });
    return { ok: n ? `Signed out of ${n} place${n === 1 ? "" : "s"}.` : "They were not signed in anywhere." };
  });
}
