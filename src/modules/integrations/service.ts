import { and, asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { integrations, memberships, orgs, type IntegrationKind } from "@/lib/db/schema";
import { isDemo } from "@/lib/env";
import { audit } from "@/lib/audit";
import { randomToken, sealJson, unsealJson } from "@/lib/secrets";

type Actor = { orgId: string; userId: string };

export class IntegrationError extends Error {}

export type Connection<C> = {
  id: string;
  config: C;
  /** The keys, opened; null when none were saved or they can no longer be opened (the server's secret changed). */
  secrets: Record<string, string> | null;
  hasSecrets: boolean;
  status: "connected" | "error";
  lastError: string | null;
  updatedAt: Date;
};

export async function getIntegration<C extends Record<string, unknown>>(db: DbOrTx, orgId: string, kind: IntegrationKind): Promise<Connection<C> | null> {
  const [row] = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.orgId, orgId), eq(integrations.kind, kind)));
  if (!row) return null;
  return {
    id: row.id,
    config: row.config as C,
    secrets: unsealJson(row.secretSealed),
    hasSecrets: !!row.secretSealed,
    status: row.status,
    lastError: row.lastError,
    updatedAt: row.updatedAt,
  };
}

/** Save a connection. Keys left undefined keep what was saved before. */
export async function saveIntegration(db: DbOrTx, actor: Actor, kind: IntegrationKind, config: Record<string, unknown>, secrets?: Record<string, string | undefined>) {
  const existing = await getIntegration(db, actor.orgId, kind);
  const merged = secrets ? { ...(existing?.secrets ?? {}), ...Object.fromEntries(Object.entries(secrets).filter(([, v]) => v !== undefined)) } : undefined;
  const values = {
    config: { ...(existing?.config ?? {}), ...config },
    ...(merged ? { secretSealed: sealJson(merged) } : {}),
    status: "connected" as const,
    lastError: null,
    connectedBy: actor.userId,
    updatedAt: new Date(),
  };
  if (existing) await db.update(integrations).set(values).where(eq(integrations.id, existing.id));
  else await db.insert(integrations).values({ orgId: actor.orgId, kind, ...values, secretSealed: merged ? sealJson(merged) : null });
  await audit(db, { ...actor, action: `${kind}.connect`, entityType: "integration", data: { kind } });
  return (await getIntegration(db, actor.orgId, kind))!;
}

export async function patchIntegrationConfig(db: DbOrTx, orgId: string, kind: IntegrationKind, patch: Record<string, unknown>) {
  const existing = await getIntegration(db, orgId, kind);
  if (!existing) return;
  await db
    .update(integrations)
    .set({ config: { ...existing.config, ...patch }, updatedAt: new Date() })
    .where(eq(integrations.id, existing.id));
}

export async function markIntegration(db: DbOrTx, orgId: string, kind: IntegrationKind, error: string | null) {
  await db
    .update(integrations)
    .set({ status: error ? "error" : "connected", lastError: error, updatedAt: new Date() })
    .where(and(eq(integrations.orgId, orgId), eq(integrations.kind, kind)));
}

export async function removeIntegration(db: DbOrTx, actor: Actor, kind: IntegrationKind) {
  await db.delete(integrations).where(and(eq(integrations.orgId, actor.orgId), eq(integrations.kind, kind)));
  await audit(db, { ...actor, action: `${kind}.disconnect`, entityType: "integration", data: { kind } });
}

/** The company an incoming call is for, from the random key in its address. */
export async function integrationByHookKey(db: DbOrTx, kind: IntegrationKind, hookKey: string) {
  if (!/^[\w-]{16,64}$/.test(hookKey)) return null;
  const rows = await db.select().from(integrations).where(eq(integrations.kind, kind));
  const row = rows.find((r) => (r.config as { hookKey?: string }).hookKey === hookKey);
  return row ? { orgId: row.orgId, config: row.config, secrets: unsealJson(row.secretSealed) } : null;
}

export function newHookKey() {
  return randomToken(18);
}

/** Sample companies are open to anyone who signs in, and the in-memory demo forgets everything: neither connects outside services. */
export async function mayConnect(db: DbOrTx, orgId: string): Promise<string | null> {
  if (isDemo()) return "The demo keeps its data in memory, so it cannot connect outside services. Run Kitwise with a database to connect them.";
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  if (org?.settings.demoBuiltOn) return "Sample companies are open to everyone who tries the demo, so they cannot connect outside services. Make a company of your own to connect yours.";
  return null;
}

export async function assertMayConnect(db: DbOrTx, orgId: string) {
  const why = await mayConnect(db, orgId);
  if (why) throw new IntegrationError(why);
}

/** Whom work arriving from outside (a web order, a Shopify order, an API call) is recorded as: the first owner. */
export async function ownerOf(db: DbOrTx, orgId: string): Promise<string> {
  const [owner] = await db
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.role, "owner")))
    .orderBy(asc(memberships.createdAt))
    .limit(1);
  if (!owner) throw new IntegrationError("This company has no owner to record the work under.");
  return owner.userId;
}
