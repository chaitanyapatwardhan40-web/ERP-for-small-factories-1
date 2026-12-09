import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getSession, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { orgs, type OrgSettings, type Role } from "@/lib/db/schema";
import { isDemo } from "@/lib/env";
import { accessFor, type Access } from "@/modules/billing/access";

/**
 * The context every server action and page runs in. orgId is mandatory for
 * every query; passing it explicitly is the tenancy rule of the codebase.
 * access says the company's version and whether it is open or read-only.
 */
export type Ctx = {
  orgId: string;
  userId: string;
  role: Role;
  session: Session;
  settings: OrgSettings;
  access: Access;
  /** Read-only because the trial or the payments stopped: only billing and sign-in settings still change. */
  locked: boolean;
};

const companyOf = cache(async (orgId: string) => {
  const db = await getDb();
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const settings = org?.settings ?? {};
  return { settings, access: await accessFor(db, orgId, settings) };
});

export async function requireOrg(): Promise<Ctx> {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!session.org || !session.role) redirect("/onboarding");
  const { settings, access } = await companyOf(session.org.id);
  // A company that asks for two-factor sign-in sends anyone without it to set it up first.
  if (settings.security?.requireTwoFactor && !session.user.twoFactor && !isDemo()) redirect("/account/security?required=1");
  return { orgId: session.org.id, userId: session.user.id, role: session.role, session, settings, access, locked: access.state === "locked" };
}

export { can, lookOnly } from "./roles";
import { can } from "./roles";

export class Forbidden extends Error {
  constructor(cap: string) {
    super(`Your role cannot do this (${cap}).`);
  }
}

export class Locked extends Error {
  constructor(why: string | null) {
    super(`${why ? `${why} ` : ""}The company is read-only until a version is chosen in Settings → Billing.`);
  }
}

/** What still works in a read-only company: choosing a version and paying. */
const OPEN_WHEN_LOCKED = new Set(["billing.manage"]);

export function assertCan(ctx: Pick<Ctx, "role"> & Partial<Pick<Ctx, "locked" | "access">>, cap: string) {
  if (ctx.locked && !OPEN_WHEN_LOCKED.has(cap)) throw new Locked(ctx.access?.why ?? null);
  if (!can(ctx.role, cap)) throw new Forbidden(cap);
}
