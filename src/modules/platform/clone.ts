import { randomUUID } from "node:crypto";
import { and, eq, getTableName } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import { memberships, orgs } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { orgTables } from "./export";
import { slugify } from "./service";

/**
 * History and files stay with the real company; a practice copy starts without them. So do its
 * connections and keys: a practice copy must never take Shopify's orders or answer the real API.
 */
const NOT_COPIED = new Set(["audit_log", "attachments", "memberships", "sessions", "messages", "integrations", "api_keys", "webhook_endpoints", "shop_links", "billing"]);

/** The copy's settings: the source's, less what would make it face the outside (the order page, the portal). */
function practiceSettings(settings: typeof orgs.$inferSelect.settings, sourceId: string) {
  return { ...settings, practiceOf: sourceId, orderPage: { ...settings.orderPage, enabled: false, key: undefined }, portal: { enabled: false } };
}

type OrgTable = { name: string; table: PgTable; columns: string[] };

/**
 * The company's tables in an order that satisfies their foreign keys: a
 * table comes after every table it points at. Self-references are ignored
 * (none of them are enforced keys).
 */
export function cloneOrder(): OrgTable[] {
  const all = orgTables().filter((t) => !NOT_COPIED.has(t.name));
  const names = new Set(all.map((t) => t.name));
  const deps = new Map<string, Set<string>>();
  for (const t of all) {
    const set = new Set<string>();
    for (const fk of getTableConfig(t.table).foreignKeys) {
      const target = getTableName(fk.reference().foreignTable);
      if (names.has(target) && target !== t.name) set.add(target);
    }
    deps.set(t.name, set);
  }
  const out: OrgTable[] = [];
  const done = new Set<string>();
  let remaining = [...all];
  while (remaining.length) {
    const ready = remaining.filter((t) => [...deps.get(t.name)!].every((d) => done.has(d)));
    if (!ready.length) throw new Error(`Circular foreign keys among ${remaining.map((t) => t.name).join(", ")}`);
    for (const t of ready) {
      out.push(t);
      done.add(t.name);
    }
    remaining = remaining.filter((t) => !done.has(t.name));
  }
  return out;
}

/** Every id inside a row (keys, foreign keys, ids kept in JSON) swapped for its copy's id. */
function remap(value: unknown, ids: Map<string, string>): unknown {
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => remap(v, ids));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, remap(v, ids)]));
  }
  return value;
}

/**
 * Copy one company's records into another, with new ids throughout. Rows are
 * inserted parent tables first so every foreign key already exists.
 */
export async function copyOrgData(db: DbOrTx, fromOrgId: string, toOrgId: string): Promise<Record<string, number>> {
  const order = cloneOrder();
  const ids = new Map<string, string>([[fromOrgId, toOrgId]]);
  const data = new Map<string, Record<string, unknown>[]>();
  for (const t of order) {
    const col = (t.table as unknown as Record<string, unknown>).orgId as Parameters<typeof eq>[0];
    const rows = (await db.select().from(t.table).where(eq(col, fromOrgId))) as Record<string, unknown>[];
    data.set(t.name, rows);
    if (t.columns.includes("id")) for (const r of rows) ids.set(r.id as string, randomUUID());
  }
  const counts: Record<string, number> = {};
  for (const t of order) {
    const rows = data.get(t.name) ?? [];
    counts[t.name] = rows.length;
    for (let i = 0; i < rows.length; i += 200) {
      // A PIN is tied to its company: the copy's people start without one.
      const chunk = rows.slice(i, i + 200).map((r) => remap(t.name === "employees" ? { ...r, pinHash: null } : r, ids) as Record<string, unknown>);
      await db.insert(t.table).values(chunk as never);
    }
  }
  return counts;
}

/** Remove every record a company holds, children first, keeping the company and its people. */
export async function wipeOrgData(db: DbOrTx, orgId: string) {
  const order = cloneOrder().reverse();
  for (const t of order) {
    const col = (t.table as unknown as Record<string, unknown>).orgId as Parameters<typeof eq>[0];
    await db.delete(t.table).where(eq(col, orgId));
  }
}

export async function practiceOf(db: DbOrTx, orgId: string): Promise<{ id: string; name: string } | null> {
  const [row] = await db.select({ id: orgs.id, settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const sourceId = row?.settings.practiceOf;
  if (!sourceId) return null;
  const [src] = await db.select({ id: orgs.id, name: orgs.name }).from(orgs).where(eq(orgs.id, sourceId));
  return src ?? null;
}

/** The practice copy a company already has, if any. */
export async function practiceFor(db: DbOrTx, orgId: string): Promise<{ id: string; name: string; updatedAt: Date } | null> {
  const rows = await db.select({ id: orgs.id, name: orgs.name, settings: orgs.settings, updatedAt: orgs.updatedAt }).from(orgs);
  const p = rows.find((r) => r.settings.practiceOf === orgId);
  return p ? { id: p.id, name: p.name, updatedAt: p.updatedAt } : null;
}

/**
 * A practice workspace: a copy of the company that its people can change,
 * break and reset. Everyone with access to the company gets the same access
 * to the copy.
 */
export async function createPracticeOrg(db: DbOrTx, actor: { orgId: string; userId: string }) {
  const [source] = await db.select().from(orgs).where(eq(orgs.id, actor.orgId));
  if (!source) throw new Error("Company not found.");
  if (source.settings.practiceOf) throw new Error("This is already a practice workspace.");
  const existing = await practiceFor(db, actor.orgId);
  if (existing) return { id: existing.id, created: false };
  let slug = `${slugify(source.name)}-practice`;
  const [taken] = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.slug, slug));
  if (taken) slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;
  const [org] = await db
    .insert(orgs)
    .values({ name: `${source.name} (practice)`, slug, settings: practiceSettings(source.settings, source.id) })
    .returning();
  const people = await db.select().from(memberships).where(eq(memberships.orgId, actor.orgId));
  if (people.length) await db.insert(memberships).values(people.map((m) => ({ orgId: org.id, userId: m.userId, role: m.role })));
  const counts = await copyOrgData(db, actor.orgId, org.id);
  await audit(db, { ...actor, action: "org.practice_create", entityType: "org", entityId: org.id, data: { rows: Object.values(counts).reduce((a, b) => a + b, 0) } });
  return { id: org.id, created: true };
}

/** Throw away everything in the practice workspace and copy the company again. */
export async function resetPracticeOrg(db: DbOrTx, actor: { orgId: string; userId: string }, practiceOrgId: string) {
  const [practice] = await db.select().from(orgs).where(eq(orgs.id, practiceOrgId));
  const sourceId = practice?.settings.practiceOf;
  if (!practice || !sourceId) throw new Error("Not a practice workspace.");
  if (sourceId !== actor.orgId && practiceOrgId !== actor.orgId) throw new Error("Not your practice workspace.");
  const [source] = await db.select().from(orgs).where(eq(orgs.id, sourceId));
  if (!source) throw new Error("The company this copies no longer exists.");
  await wipeOrgData(db, practiceOrgId);
  await db.update(orgs).set({ settings: practiceSettings(source.settings, source.id), updatedAt: new Date() }).where(eq(orgs.id, practiceOrgId));
  const counts = await copyOrgData(db, sourceId, practiceOrgId);
  await audit(db, { orgId: sourceId, userId: actor.userId, action: "org.practice_reset", entityType: "org", entityId: practiceOrgId, data: { rows: Object.values(counts).reduce((a, b) => a + b, 0) } });
  return counts;
}

export async function deletePracticeOrg(db: DbOrTx, actor: { orgId: string; userId: string }, practiceOrgId: string) {
  const [practice] = await db.select().from(orgs).where(and(eq(orgs.id, practiceOrgId)));
  if (!practice?.settings.practiceOf) throw new Error("Not a practice workspace.");
  if (practice.settings.practiceOf !== actor.orgId) throw new Error("Not your practice workspace.");
  await db.delete(orgs).where(eq(orgs.id, practiceOrgId));
  await audit(db, { ...actor, action: "org.practice_delete", entityType: "org", entityId: practiceOrgId });
}
