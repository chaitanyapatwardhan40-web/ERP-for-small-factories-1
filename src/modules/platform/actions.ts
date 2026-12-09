"use server";

import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { memberships, orgs, users } from "@/lib/db/schema";
import { verifyPassword } from "@/lib/auth/password";
import { createSession, destroySession, endSessions, getSession, requestOrigin, switchSessionOrg } from "@/lib/auth/session";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { audit } from "@/lib/audit";
import { formObject, optNum, optStr, pickAddress, reqStr, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { BUSINESS_TYPES, businessTypeOf, type BusinessType } from "@/lib/modes";
import { DEMO_LOGIN, isDemo, showsDemoLogin } from "@/lib/env";
import { safeNext } from "@/lib/next-path";

const BUSINESS_TYPE_IDS = BUSINESS_TYPES.map((t) => t.id) as [BusinessType, ...BusinessType[]];
import { addMember, createOrg, orgsForUser, registerUser } from "./service";
import { createPracticeOrg, deletePracticeOrg, resetPracticeOrg } from "./clone";
import { revalidatePath } from "next/cache";
import { allows, EDITION_INFO, PART_WORDS } from "@/lib/editions";
import { cookies } from "next/headers";
import { passwordProblem } from "@/lib/auth/password-rules";
import { LIMITS, clearFailures, limitKey, overLimit, recordFailure } from "@/lib/auth/limits";
import { PENDING_COOKIE, pendingToken } from "@/modules/platform/signin";

export async function registerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const input = z
      .object({ name: reqStr, email: z.string().email(), password: z.string(), shopName: reqStr, businessType: z.enum(BUSINESS_TYPE_IDS).optional() })
      .parse(formObject(formData));
    const problem = passwordProblem(input.password, input);
    if (problem) return { error: problem };
    const db = await getDb();
    const { ip } = await requestOrigin();
    const ipKey = limitKey("register", ip);
    if (await overLimit(db, ipKey, LIMITS.register)) return { error: "Too many new companies from this address in the last hour. Try again later." };
    await recordFailure(db, ipKey);
    const user = await registerUser(db, input);
    const org = await createOrg(db, { name: input.shopName, ownerUserId: user.id, businessType: input.businessType });
    await createSession(user.id, org.id);
    redirect("/");
  });
}

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const input = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(formObject(formData));
    const db = await getDb();
    const email = input.email.trim().toLowerCase();
    const { ip } = await requestOrigin();
    const emailKey = limitKey("login", email);
    const ipKey = limitKey("login-ip", ip);
    if ((await overLimit(db, emailKey, LIMITS.loginEmail)) || (await overLimit(db, ipKey, LIMITS.loginIp))) {
      return { error: "Too many wrong tries. Wait 15 minutes, or set a new password with Forgot your password." };
    }
    const [user] = await db.select().from(users).where(eq(users.email, email));
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      await recordFailure(db, emailKey, ipKey);
      return { error: "Email or password is wrong." };
    }
    await clearFailures(db, emailKey);
    const next = safeNext(String(formData.get("next") ?? "")) ?? "/";
    if (user.totpEnabledAt && !isDemo()) {
      // The password was right; the code from the app comes next.
      const jar = await cookies();
      jar.set(PENDING_COOKIE, pendingToken(user.id, next), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 600 });
      redirect("/login/code");
    }
    const mine = await orgsForUser(db, user.id);
    await createSession(user.id, mine[0]?.id ?? null);
    redirect(mine.length ? next : "/onboarding");
  });
}

/**
 * Demo only: open one of the sample companies as its owner. The demo
 * account's password is printed on the sign-in page anyway; this saves typing
 * it and lands in the company that was picked.
 */
export async function demoEnterAction(formData: FormData) {
  if (!showsDemoLogin()) redirect("/login");
  const type = String(formData.get("type") ?? "");
  const db = await getDb();
  const [user] = await db.select().from(users).where(eq(users.email, DEMO_LOGIN.email));
  if (!user) redirect("/login");
  const mine = await db
    .select({ id: orgs.id, settings: orgs.settings })
    .from(memberships)
    .innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(eq(memberships.userId, user.id))
    .orderBy(asc(orgs.createdAt));
  const samples = mine.filter((o) => o.settings.demoBuiltOn);
  const target = samples.find((o) => businessTypeOf(o.settings) === type) ?? samples[0] ?? mine[0];
  await createSession(user.id, target?.id ?? null);
  redirect(target ? (safeNext(String(formData.get("next") ?? "")) ?? "/") : "/onboarding");
}

export async function logoutAction() {
  await destroySession();
  redirect("/login");
}

export async function createOrgAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const session = await getSession();
    if (!session) redirect("/login");
    const input = z.object({ shopName: reqStr, overheadPct: optNum, taxRatePct: optNum, businessType: z.enum(BUSINESS_TYPE_IDS).optional() }).parse(formObject(formData));
    const db = await getDb();
    const org = await createOrg(db, { name: input.shopName, ownerUserId: session.user.id, overheadPct: input.overheadPct, taxRatePct: input.taxRatePct, businessType: input.businessType });
    await switchSessionOrg(org.id);
    redirect("/");
  });
}

export async function switchOrgAction(formData: FormData) {
  const session = await getSession();
  if (!session) redirect("/login");
  const orgId = String(formData.get("orgId") ?? "");
  const db = await getDb();
  const mine = await orgsForUser(db, session.user.id);
  if (mine.some((o) => o.id === orgId)) await switchSessionOrg(orgId);
  revalidatePath("/", "layout");
  redirect("/");
}

export async function updateSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const raw = formObject(formData);
    const input = z
      .object({
        name: reqStr,
        currency: z.string().length(3).default("USD"),
        defaultTermsDays: optNum,
        defaultTaxRatePct: optNum,
        overheadPct: optNum,
        defaultMarginPct: optNum,
        overReceiptPct: optNum,
        legalName: optStr,
        phone: optStr,
        email: optStr,
        website: optStr,
        taxId: optStr,
        quoteTerms: optStr,
        poTerms: optStr,
        invoiceTerms: optStr,
        invoiceFooter: optStr,
      })
      .parse(raw);
    const db = await getDb();
    const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
    const address = pickAddress(raw, "co") ?? org.settings.company?.address;
    await db
      .update(orgs)
      .set({
        name: input.name,
        settings: {
          ...org.settings,
          currency: input.currency,
          defaultTermsDays: input.defaultTermsDays ?? org.settings.defaultTermsDays,
          defaultTaxRatePct: input.defaultTaxRatePct ?? org.settings.defaultTaxRatePct,
          overheadPct: input.overheadPct ?? org.settings.overheadPct,
          defaultMarginPct: input.defaultMarginPct ?? org.settings.defaultMarginPct,
          overReceiptPct: input.overReceiptPct ?? org.settings.overReceiptPct ?? 0,
          company: {
            legalName: input.legalName || undefined,
            address: address ?? undefined,
            phone: input.phone || undefined,
            email: input.email || undefined,
            website: input.website || undefined,
            taxId: input.taxId || undefined,
          },
          documents: {
            quoteTerms: input.quoteTerms || undefined,
            poTerms: input.poTerms || undefined,
            invoiceTerms: input.invoiceTerms || undefined,
            invoiceFooter: input.invoiceFooter || undefined,
          },
        },
        updatedAt: new Date(),
      })
      .where(eq(orgs.id, ctx.orgId));
    revalidatePath("/settings");
    return { ok: "Settings saved." };
  });
}

export async function addMemberAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z
      .object({ email: z.string().email(), role: z.enum(["owner", "office", "shop", "accountant", "readonly"]) })
      .parse(formObject(formData));
    const db = await getDb();
    await addMember(db, ctx.orgId, input.email, input.role);
    revalidatePath("/settings");
    return { ok: `${input.email} is now ${input.role}.` };
  });
}

export async function removeMemberAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const id = String(formData.get("id") ?? "");
  const db = await getDb();
  const [m] = await db.select().from(memberships).where(eq(memberships.id, id));
  if (m && m.orgId === ctx.orgId && m.userId !== ctx.userId) {
    await db.delete(memberships).where(eq(memberships.id, id));
  }
  revalidatePath("/settings");
}

export async function changeRoleAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const id = String(formData.get("id") ?? "");
  const role = String(formData.get("role") ?? "") as "owner" | "office" | "shop" | "accountant" | "readonly";
  const db = await getDb();
  const [m] = await db.select().from(memberships).where(eq(memberships.id, id));
  if (m && m.orgId === ctx.orgId && m.userId !== ctx.userId && ["owner", "office", "shop", "accountant", "readonly"].includes(role)) {
    await db.update(memberships).set({ role }).where(eq(memberships.id, id));
    await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "member.role", entityType: "membership", entityId: id, data: { role } });
  }
  revalidatePath("/settings");
}

export async function changePasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    const input = z.object({ current: z.string().min(1, "Enter your current password"), next: z.string(), confirm: z.string() }).parse(formObject(formData));
    if (input.next !== input.confirm) return { error: "New passwords do not match" };
    const db = await getDb();
    const { hashPassword } = await import("@/lib/auth/password");
    const [u] = await db.select().from(users).where(eq(users.id, ctx.userId));
    if (u && showsDemoLogin() && u.email.endsWith("@kitwise.demo")) return { error: "The demo accounts keep their password, so everyone trying the demo can sign in." };
    if (!u || !(await verifyPassword(input.current, u.passwordHash))) return { error: "Current password is wrong" };
    const problem = passwordProblem(input.next, u);
    if (problem) return { error: problem };
    await db.update(users).set({ passwordHash: await hashPassword(input.next), passwordChangedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, u.id));
    // Anywhere else this person was signed in with the old password is signed out.
    const others = await endSessions(u.id, { except: ctx.session.id });
    await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "user.password", entityType: "user", entityId: u.id });
    return { ok: others ? `Password changed. Signed out of ${others} other place${others === 1 ? "" : "s"}.` : "Password changed." };
  });
}

export async function inviteMemberAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const input = z.object({ email: z.string().email(), name: reqStr, role: z.enum(["owner", "office", "shop", "accountant", "readonly"]), password: z.string() }).parse(formObject(formData));
    const db = await getDb();
    const [existing] = await db.select().from(users).where(eq(users.email, input.email.trim().toLowerCase()));
    const problem = existing ? null : passwordProblem(input.password, input);
    if (problem) return { error: `Temporary password: ${problem}` };
    if (!existing) await registerUser(db, { email: input.email, name: input.name, password: input.password });
    await addMember(db, ctx.orgId, input.email, input.role);
    await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "member.invite", entityType: "membership", entityId: ctx.orgId, data: { email: input.email, role: input.role } });
    revalidatePath("/settings");
    return { ok: existing ? `${input.email} added as ${input.role}.` : `Account created for ${input.email}; share the temporary password with them.` };
  });
}

/** Which parts of the system the company uses. Turning a mode off hides screens; it never deletes data. */
export async function updateModesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "settings.edit");
    const raw = formObject(formData);
    const businessType = z.enum(BUSINESS_TYPE_IDS).optional().parse(raw.businessType);
    const modes = {
      make: raw.make === "on",
      stock: raw.stock === "on",
      serve: raw.serve === "on",
      retail: raw.retail === "on",
      sellOnline: raw.sellOnline === "on",
    };
    if (!Object.values(modes).some(Boolean)) throw new Error("Keep at least one part of the system on.");
    const db = await getDb();
    const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
    // The version decides which parts may be on; a bigger version is chosen in Billing.
    const edition = org.settings.edition;
    const outside = (Object.keys(modes) as (keyof typeof modes)[]).filter((k) => modes[k] && !allows(edition, k));
    if (outside.length) throw new Error(`${EDITION_INFO[edition ?? "everything"].label} does not include ${outside.map((k) => PART_WORDS[k]).join(" or ")}. Change version in Settings → Billing.`);
    await db
      .update(orgs)
      .set({ settings: { ...org.settings, modes, businessType: (businessType ?? org.settings.businessType ?? "other") as typeof org.settings.businessType }, updatedAt: new Date() })
      .where(eq(orgs.id, ctx.orgId));
    await audit(db, { ...ctx, action: "org.modes", entityType: "org", entityId: ctx.orgId, data: { ...modes, businessType } });
    revalidatePath("/", "layout");
    return { ok: "Saved. The menu follows what you turned on." };
  });
}

/** Hide the setup checklist on Today. */
export async function dismissSetupAction() {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const db = await getDb();
  const [org] = await db.select().from(orgs).where(eq(orgs.id, ctx.orgId));
  await db.update(orgs).set({ settings: { ...org.settings, setup: { dismissed: true } }, updatedAt: new Date() }).where(eq(orgs.id, ctx.orgId));
  revalidatePath("/");
  redirect("/");
}

/** Make the practice copy of this company and open it. */
export async function createPracticeAction() {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const db = await getDb();
  const { id } = await db.transaction((tx) => createPracticeOrg(tx, ctx));
  await switchSessionOrg(id);
  revalidatePath("/", "layout");
  redirect("/?practice=new");
}

/** Throw away the practice copy's changes and copy the company again. */
export async function resetPracticeAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const id = String(formData.get("id") ?? "");
  const db = await getDb();
  await db.transaction((tx) => resetPracticeOrg(tx, ctx, id));
  revalidatePath("/", "layout");
  redirect(ctx.orgId === id ? "/?practice=reset" : "/settings");
}

export async function deletePracticeAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "settings.edit");
  const id = String(formData.get("id") ?? "");
  const db = await getDb();
  await db.transaction((tx) => deletePracticeOrg(tx, ctx, id));
  revalidatePath("/", "layout");
  redirect("/settings");
}

/** Leave the practice copy for the real company. */
export async function leavePracticeAction() {
  const ctx = await requireOrg();
  const db = await getDb();
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
  const source = org?.settings.practiceOf;
  if (source) {
    const mine = await orgsForUser(db, ctx.userId);
    if (mine.some((o) => o.id === source)) await switchSessionOrg(source);
  }
  revalidatePath("/", "layout");
  redirect("/");
}
