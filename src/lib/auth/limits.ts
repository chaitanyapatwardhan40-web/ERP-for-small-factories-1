import { createHash } from "node:crypto";
import { and, count, eq, gt, lt } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { authAttempts } from "@/lib/db/schema";

/**
 * Limits on guessing: failed tries are counted per email, per person and per
 * address over a window, and past the limit the answer is "wait" whatever
 * was typed. Keys never hold an email in the clear.
 */
export type Limit = { max: number; minutes: number };

export const LIMITS = {
  /** A password for one email address. */
  loginEmail: { max: 5, minutes: 15 },
  /** Passwords from one address, any email: a shared office counts as one. */
  loginIp: { max: 30, minutes: 15 },
  /** Two-factor codes for one person. */
  code: { max: 5, minutes: 15 },
  /** New companies from one address. */
  register: { max: 10, minutes: 60 },
  /** Reset links for one email, and from one address. */
  resetEmail: { max: 3, minutes: 60 },
  resetIp: { max: 10, minutes: 60 },
} satisfies Record<string, Limit>;

export function limitKey(kind: string, value: string): string {
  return `${kind}:${createHash("sha256").update(value.trim().toLowerCase()).digest("hex").slice(0, 32)}`;
}

/** Failures for a key inside its window. */
export async function failures(db: DbOrTx, key: string, limit: Limit): Promise<number> {
  const since = new Date(Date.now() - limit.minutes * 60_000);
  const [r] = await db
    .select({ n: count() })
    .from(authAttempts)
    .where(and(eq(authAttempts.key, key), eq(authAttempts.ok, false), gt(authAttempts.createdAt, since)));
  return Number(r?.n ?? 0);
}

export async function overLimit(db: DbOrTx, key: string, limit: Limit): Promise<boolean> {
  return (await failures(db, key, limit)) >= limit.max;
}

export async function recordFailure(db: DbOrTx, ...keys: string[]) {
  for (const key of keys) await db.insert(authAttempts).values({ key, ok: false });
}

/** A good sign-in clears the count for its email, so a slip earlier does not linger. */
export async function clearFailures(db: DbOrTx, key: string) {
  await db.delete(authAttempts).where(and(eq(authAttempts.key, key), eq(authAttempts.ok, false)));
}

/** The morning job: attempts older than a day are no use to any limit. */
export async function pruneAttempts(db: DbOrTx) {
  await db.delete(authAttempts).where(lt(authAttempts.createdAt, new Date(Date.now() - 86_400_000)));
}
