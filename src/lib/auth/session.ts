import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { and, asc, eq, gt, lt, or, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { isDemo } from "@/lib/env";
import { memberships, orgs, sessions, users, type Role } from "@/lib/db/schema";

export const SESSION_COOKIE = "kw_session";
const SESSION_DAYS = 30;

export type SessionUser = { id: string; email: string; name: string; twoFactor: boolean };
export type Session = {
  id: string;
  user: SessionUser;
  org: { id: string; name: string; slug: string } | null;
  role: Role | null;
};

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function cookieOptions(expiresAt: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  };
}

// --- Demo mode: stateless signed cookies ------------------------------------
// Serverless instances in demo mode each hold their own in-memory database, so
// a session row written by one instance would be unknown to the next. The
// cookie therefore carries the user and org ids with a signature instead.
// The data behind it is the public sample company, so the key only needs to
// be the same on every instance, not secret.
const DEMO_PREFIX = "d1.";

function demoKey() {
  return createHash("sha256")
    .update(`kitwise-demo:${process.env.SESSION_SECRET ?? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? ""}`)
    .digest();
}

function signDemo(payload: string) {
  return createHmac("sha256", demoKey()).update(payload).digest("base64url");
}

function demoToken(userId: string, orgId: string | null, expiresAt: Date) {
  const payload = `${userId}.${orgId ?? "-"}.${expiresAt.getTime()}`;
  return `${DEMO_PREFIX}${payload}.${signDemo(payload)}`;
}

function parseDemoToken(token: string): { userId: string; orgId: string | null } | null {
  if (!token.startsWith(DEMO_PREFIX)) return null;
  const parts = token.slice(DEMO_PREFIX.length).split(".");
  if (parts.length !== 4) return null;
  const [userId, org, exp, sig] = parts;
  const expected = signDemo(`${userId}.${org}.${exp}`);
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  if (Number(exp) < Date.now()) return null;
  return { userId, orgId: org === "-" ? null : org };
}

// -----------------------------------------------------------------------------

export async function createSession(userId: string, orgId: string | null) {
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  const jar = await cookies();
  if (isDemo()) {
    jar.set(SESSION_COOKIE, demoToken(userId, orgId, expiresAt), cookieOptions(expiresAt));
    return;
  }
  const db = await getDb();
  const token = randomBytes(32).toString("base64url");
  const where = await requestOrigin();
  await db.insert(sessions).values({ tokenHash: hashToken(token), userId, orgId, expiresAt, userAgent: where.userAgent, ip: where.ip, lastSeenAt: new Date() });
  jar.set(SESSION_COOKIE, token, cookieOptions(expiresAt));
}

/** The browser and address a request came from, for the list of places someone is signed in and the limits on guessing. */
export async function requestOrigin(): Promise<{ userAgent: string | null; ip: string }> {
  try {
    const h = await headers();
    const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "local";
    return { userAgent: h.get("user-agent")?.slice(0, 300) ?? null, ip: ip.slice(0, 64) };
  } catch {
    return { userAgent: null, ip: "local" };
  }
}

/** Sign a person out everywhere (a new password, an owner's request), or everywhere but here. */
export async function endSessions(userId: string, opts: { except?: string } = {}) {
  const db = await getDb();
  const rows = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId));
  const drop = rows.filter((r) => r.id !== opts.except).map((r) => r.id);
  for (const id of drop) await db.delete(sessions).where(eq(sessions.id, id));
  return drop.length;
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token && !token.startsWith(DEMO_PREFIX)) {
    const db = await getDb();
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }
  jar.delete(SESSION_COOKIE);
}

/** Switch the org the session is working in (must be a member). */
export async function switchSessionOrg(orgId: string) {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return;
  const demo = parseDemoToken(token);
  if (demo) {
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
    jar.set(SESSION_COOKIE, demoToken(demo.userId, orgId, expiresAt), cookieOptions(expiresAt));
    return;
  }
  const db = await getDb();
  await db.update(sessions).set({ orgId }).where(eq(sessions.tokenHash, hashToken(token)));
}

export async function getSession(): Promise<Session | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const db = await getDb();

  let row: { sessionId: string; orgId: string | null; userId: string; email: string; name: string; twoFactor: Date | null } | undefined;
  const demo = parseDemoToken(token);
  if (demo) {
    const [u] = await db.select({ id: users.id, email: users.email, name: users.name, twoFactor: users.totpEnabledAt }).from(users).where(eq(users.id, demo.userId)).limit(1);
    if (!u) return null;
    row = { sessionId: "demo", orgId: demo.orgId, userId: u.id, email: u.email, name: u.name, twoFactor: u.twoFactor };
  } else {
    [row] = await db
      .select({
        sessionId: sessions.id,
        orgId: sessions.orgId,
        userId: users.id,
        email: users.email,
        name: users.name,
        twoFactor: users.totpEnabledAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
      .limit(1);
    // When this browser was last seen, at most once every five minutes.
    if (row) {
      const stale = new Date(Date.now() - 5 * 60_000);
      await db
        .update(sessions)
        .set({ lastSeenAt: new Date() })
        .where(and(eq(sessions.id, row.sessionId), or(isNull(sessions.lastSeenAt), lt(sessions.lastSeenAt, stale))));
    }
  }
  if (!row) return null;

  let org: Session["org"] = null;
  let role: Role | null = null;
  if (row.orgId) {
    const [m] = await db
      .select({ role: memberships.role, id: orgs.id, name: orgs.name, slug: orgs.slug })
      .from(memberships)
      .innerJoin(orgs, eq(orgs.id, memberships.orgId))
      .where(and(eq(memberships.userId, row.userId), eq(memberships.orgId, row.orgId)))
      .limit(1);
    if (m) {
      org = { id: m.id, name: m.name, slug: m.slug };
      role = m.role;
    }
  }
  if (!org) {
    // The company this session was in is gone (a removed practice copy, a
    // sample company put back from a newer image): carry on in their first one.
    const [m] = await db
      .select({ role: memberships.role, id: orgs.id, name: orgs.name, slug: orgs.slug })
      .from(memberships)
      .innerJoin(orgs, eq(orgs.id, memberships.orgId))
      .where(eq(memberships.userId, row.userId))
      .orderBy(asc(orgs.createdAt))
      .limit(1);
    if (m) {
      org = { id: m.id, name: m.name, slug: m.slug };
      role = m.role;
    }
  }
  return {
    id: row.sessionId,
    user: { id: row.userId, email: row.email, name: row.name, twoFactor: !!row.twoFactor },
    org,
    role,
  };
}
