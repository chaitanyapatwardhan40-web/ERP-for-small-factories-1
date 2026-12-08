import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { apiKeys, apiRequests, orgs } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { randomToken, sha256 } from "@/lib/secrets";

type Actor = { orgId: string; userId: string };

export class ApiKeyError extends Error {}

/** Calls a key may make in a minute before it is asked to wait. */
export const RATE_PER_MINUTE = 120;

/**
 * A key for the API. A practice copy's keys start kw_test_, so a key made for
 * trying things never works against the real company, and the other way round.
 * Only the hash is kept: the key is shown once.
 */
export async function createApiKey(db: DbOrTx, actor: Actor, input: { name: string; access: "read" | "write" }) {
  const name = input.name.trim();
  if (!name) throw new ApiKeyError("Name the key after what will use it, for example \"Warehouse app\".");
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const key = `${org?.settings.practiceOf ? "kw_test_" : "kw_live_"}${randomToken(24)}`;
  const [row] = await db
    .insert(apiKeys)
    .values({ orgId: actor.orgId, name: name.slice(0, 80), prefix: key.slice(0, 12), keyHash: sha256(key), access: input.access, createdBy: actor.userId })
    .returning();
  await audit(db, { ...actor, action: "api.key_create", entityType: "api_key", entityId: row.id, data: { name: row.name, access: row.access } });
  return { key, row };
}

export async function revokeApiKey(db: DbOrTx, actor: Actor, id: string) {
  const [row] = await db
    .update(apiKeys)
    .set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.orgId, actor.orgId), isNull(apiKeys.revokedAt)))
    .returning();
  if (row) await audit(db, { ...actor, action: "api.key_revoke", entityType: "api_key", entityId: row.id, data: { name: row.name } });
  return row ?? null;
}

export async function listApiKeys(db: DbOrTx, orgId: string) {
  return db.select().from(apiKeys).where(eq(apiKeys.orgId, orgId)).orderBy(desc(apiKeys.createdAt));
}

/** The key behind a request, if it is live. */
export async function keyFor(db: DbOrTx, bearer: string | null) {
  const m = /^Bearer\s+(kw_(?:live|test)_[\w-]{20,})$/i.exec(bearer?.trim() ?? "");
  if (!m) return null;
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, sha256(m[1])), isNull(apiKeys.revokedAt)));
  return row ?? null;
}

export async function callsLastMinute(db: DbOrTx, keyId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(apiRequests)
    .where(and(eq(apiRequests.keyId, keyId), gt(apiRequests.createdAt, new Date(Date.now() - 60_000))));
  return row?.n ?? 0;
}

export async function logApiCall(db: DbOrTx, input: { orgId: string; keyId: string; method: string; path: string; status: number; ms: number; lastUsedAt: Date | null }) {
  await db.insert(apiRequests).values({ orgId: input.orgId, keyId: input.keyId, method: input.method, path: input.path.slice(0, 300), status: input.status, ms: input.ms });
  if (!input.lastUsedAt || Date.now() - input.lastUsedAt.getTime() > 60_000) await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, input.keyId));
}

export async function recentApiCalls(db: DbOrTx, orgId: string, limit = 25) {
  return db
    .select({ id: apiRequests.id, at: apiRequests.createdAt, method: apiRequests.method, path: apiRequests.path, status: apiRequests.status, ms: apiRequests.ms, key: apiKeys.name })
    .from(apiRequests)
    .leftJoin(apiKeys, eq(apiKeys.id, apiRequests.keyId))
    .where(eq(apiRequests.orgId, orgId))
    .orderBy(desc(apiRequests.createdAt))
    .limit(limit);
}
