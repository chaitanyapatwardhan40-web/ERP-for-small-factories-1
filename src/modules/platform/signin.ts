import { createHmac } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { memberships, orgs, passwordResets, sessions, users } from "@/lib/db/schema";
import { hashPassword } from "@/lib/auth/password";
import { passwordProblem } from "@/lib/auth/password-rules";
import { LIMITS, limitKey, overLimit, recordFailure } from "@/lib/auth/limits";
import { checkTotp, hashRecovery, newRecoveryCodes, newTotpSecret, otpauthUrl } from "@/lib/auth/totp";
import { randomToken, sameText, seal, serverKey, sha256, unseal } from "@/lib/secrets";
import { appUrl } from "@/lib/env";
import { audit } from "@/lib/audit";
import { resendSender, type Sender } from "@/modules/messages/provider";

export class SignInError extends Error {}

/**
 * The step between a right password and a session when two-factor sign-in is
 * on: a short-lived signed token naming the person and where they were going.
 */
export const PENDING_COOKIE = "kw_2fa";
const PENDING_MINUTES = 10;

export function pendingToken(userId: string, next: string, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ u: userId, n: next, x: now + PENDING_MINUTES * 60_000 })).toString("base64url");
  return `t1.${payload}.${createHmac("sha256", serverKey("2fa")).update(payload).digest("base64url")}`;
}

export function readPendingToken(token: string | undefined | null, now = Date.now()): { userId: string; next: string } | null {
  if (!token?.startsWith("t1.")) return null;
  const [, payload, sig] = token.split(".");
  if (!payload || !sig || !sameText(sig, createHmac("sha256", serverKey("2fa")).update(payload).digest("base64url"))) return null;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString()) as { u: string; n: string; x: number };
    return v.x > now ? { userId: v.u, next: v.n } : null;
  } catch {
    return null;
  }
}

/** A code from the app, or one of the recovery codes (used up). Limited to five wrong tries in 15 minutes. */
export async function verifySecondFactor(db: DbOrTx, userId: string, code: string): Promise<"app" | "recovery"> {
  const key = limitKey("code", userId);
  if (await overLimit(db, key, LIMITS.code)) throw new SignInError("Too many wrong codes. Wait 15 minutes and sign in again.");
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u?.totpEnabledAt || !u.totpSecretSealed) throw new SignInError("Two-factor sign-in is not on for this account.");
  const secret = unseal(u.totpSecretSealed);
  const step = secret ? checkTotp(secret, code, u.totpLastStep) : null;
  if (step != null) {
    await db.update(users).set({ totpLastStep: step }).where(eq(users.id, userId));
    return "app";
  }
  const hashed = hashRecovery(code);
  if (u.recoveryHashes.includes(hashed)) {
    await db.update(users).set({ recoveryHashes: u.recoveryHashes.filter((h) => h !== hashed) }).where(eq(users.id, userId));
    return "recovery";
  }
  await recordFailure(db, key);
  throw new SignInError(secret ? "That code is not right. Use the newest six digits from the app, or a recovery code." : "The two-factor key can no longer be read on this server. Use a recovery code.");
}

/** Start setting up the app: a new secret, kept sealed until a first code confirms it. */
export async function beginTotp(db: DbOrTx, userId: string) {
  const [u] = await db.select({ email: users.email, enabled: users.totpEnabledAt }).from(users).where(eq(users.id, userId));
  if (!u) throw new SignInError("No such person.");
  if (u.enabled) throw new SignInError("Two-factor sign-in is already on.");
  const secret = newTotpSecret();
  await db.update(users).set({ totpSecretSealed: seal(secret), totpLastStep: null }).where(eq(users.id, userId));
  return { secret, url: otpauthUrl(secret, u.email) };
}

/** The secret waiting to be confirmed, to show again after a wrong code. */
export async function pendingTotp(db: DbOrTx, userId: string) {
  const [u] = await db.select({ email: users.email, sealed: users.totpSecretSealed, enabled: users.totpEnabledAt }).from(users).where(eq(users.id, userId));
  if (!u?.sealed || u.enabled) return null;
  const secret = unseal(u.sealed);
  return secret ? { secret, url: otpauthUrl(secret, u.email) } : null;
}

/** The first code proves the app holds the secret: two-factor goes on, and ten recovery codes are shown once. */
export async function confirmTotp(db: DbOrTx, userId: string, code: string, orgId: string | null): Promise<string[]> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  const secret = u?.totpSecretSealed ? unseal(u.totpSecretSealed) : null;
  if (!u || !secret) throw new SignInError("Start again: Turn on two-factor sign-in.");
  const step = checkTotp(secret, code, null);
  if (step == null) throw new SignInError("That code is not right. Check the phone's clock, then type the newest six digits.");
  const codes = newRecoveryCodes();
  await db.update(users).set({ totpEnabledAt: new Date(), totpLastStep: step, recoveryHashes: codes.map(hashRecovery) }).where(eq(users.id, userId));
  if (orgId) await audit(db, { orgId, userId, action: "user.2fa.on", entityType: "user", entityId: userId });
  return codes;
}

export async function newRecoveryCodesFor(db: DbOrTx, userId: string): Promise<string[]> {
  const codes = newRecoveryCodes();
  await db.update(users).set({ recoveryHashes: codes.map(hashRecovery) }).where(eq(users.id, userId));
  return codes;
}

export async function disableTotp(db: DbOrTx, userId: string, orgId: string | null) {
  await db.update(users).set({ totpSecretSealed: null, totpEnabledAt: null, totpLastStep: null, recoveryHashes: [] }).where(eq(users.id, userId));
  if (orgId) await audit(db, { orgId, userId, action: "user.2fa.off", entityType: "user", entityId: userId });
}

/** Whether any company this person belongs to asks for two-factor sign-in (they cannot turn it off then). */
export async function twoFactorRequiredFor(db: DbOrTx, userId: string): Promise<boolean> {
  const rows = await db.select({ settings: orgs.settings }).from(memberships).innerJoin(orgs, eq(orgs.id, memberships.orgId)).where(eq(memberships.userId, userId));
  return rows.some((r) => !!r.settings.security?.requireTwoFactor);
}

const RESET_MINUTES = 60;

/**
 * "Forgot your password": a link valid for an hour, used once, sent only if
 * the address has an account; the answer is the same either way.
 */
export async function requestPasswordReset(db: DbOrTx, rawEmail: string, ip: string, sender: Sender | null = resendSender()): Promise<{ sent: boolean; limited: boolean }> {
  const email = rawEmail.trim().toLowerCase();
  const ek = limitKey("reset", email);
  const ik = limitKey("reset-ip", ip);
  if ((await overLimit(db, ek, LIMITS.resetEmail)) || (await overLimit(db, ik, LIMITS.resetIp))) return { sent: false, limited: true };
  // Each request counts against the limits, found or not.
  await recordFailure(db, ek, ik);
  const [u] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.email, email));
  if (!u || !sender) return { sent: false, limited: false };
  const token = randomToken(32);
  await db.insert(passwordResets).values({ tokenHash: sha256(token), userId: u.id, expiresAt: new Date(Date.now() + RESET_MINUTES * 60_000) });
  const url = `${appUrl()}/login/reset/${token}`;
  const from = `Kitwise <${process.env.EMAIL_FROM || "onboarding@resend.dev"}>`;
  await sender({
    from,
    to: [email],
    subject: "Set a new Kitwise password",
    html: `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23;max-width:560px"><p>Someone asked to set a new password for ${email}. If it was you:</p><p style="margin:16px 0"><a href="${url}" style="background:#0f7b6c;color:#fff;padding:10px 16px;border-radius:4px;text-decoration:none">Set a new password</a></p><p style="color:#555">The link works once, for the next hour. If you did not ask, ignore this email; your password stays as it is.</p></div>`,
    text: `Set a new Kitwise password: ${url}\nThe link works once, for the next hour. If you did not ask, ignore this email.`,
  }).catch(() => null);
  return { sent: true, limited: false };
}

export async function peekPasswordReset(db: DbOrTx, token: string) {
  const [row] = await db
    .select({ id: passwordResets.id, email: users.email })
    .from(passwordResets)
    .innerJoin(users, eq(users.id, passwordResets.userId))
    .where(and(eq(passwordResets.tokenHash, sha256(token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())));
  return row ?? null;
}

/** Set the new password, use up the link and sign the person out everywhere: anyone who had the old password is out. */
export async function resetPassword(db: DbOrTx, token: string, password: string) {
  const [row] = await db
    .select({ id: passwordResets.id, userId: passwordResets.userId, email: users.email, name: users.name })
    .from(passwordResets)
    .innerJoin(users, eq(users.id, passwordResets.userId))
    .where(and(eq(passwordResets.tokenHash, sha256(token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())));
  if (!row) throw new SignInError("This link has been used or has run out. Ask for a new one.");
  const problem = passwordProblem(password, row);
  if (problem) throw new SignInError(problem);
  await db.update(users).set({ passwordHash: await hashPassword(password), passwordChangedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, row.userId));
  await db.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.id, row.id));
  await db.delete(sessions).where(eq(sessions.userId, row.userId));
  return row.email;
}

/** The operator's help for someone locked out with no email on the site: a temporary password, shown once. */
export async function temporaryPassword(db: DbOrTx, userId: string): Promise<string> {
  const pw = `${randomToken(9)}`;
  await db.update(users).set({ passwordHash: await hashPassword(pw), passwordChangedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, userId));
  await db.delete(sessions).where(eq(sessions.userId, userId));
  return pw;
}
