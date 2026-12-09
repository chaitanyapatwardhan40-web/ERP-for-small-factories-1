/**
 * The sample companies travel as one database image, data/demo.tar.gz.
 *
 * Demo mode runs the image itself, in memory. A shared database (Postgres with
 * KITWISE_SEED=demo) gets a copy of its rows instead: loaded in bulk on first
 * start, a hundred statements rather than the tens of thousands the seed would
 * send over the network; moved forward when the date changes; and put back as
 * built every night, so the demo accounts keep their passwords and each day
 * starts clean. Companies that other people sign up for are never touched.
 */
import fs from "node:fs";
import { createHash } from "node:crypto";
import { and, getTableName, inArray, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import { addDays, today } from "@/lib/money";
import * as schema from "./schema";
import { DEMO_SNAPSHOT, MIGRATIONS } from "./files";
import { rollForward } from "./demo-clock";
import type { Db, DbOrTx } from "./index";

type Row = Record<string, unknown>;
type Table = { name: string; table: PgTable; columns: number; scoped: boolean };

/** Taken by the first-start load and by every put-back, so instances never overlap. */
export const LOCK_SAMPLES = 727272;
/** The night's put-back waits for this hour on the server clock: 07:00 UTC is 2 a.m. in New York. */
export const PUT_BACK_HOUR = 7;

let ordered: Table[] | undefined;

/** Not part of the companies: sign-ins, phones, and the running of the service. A put-back leaves them alone. */
const PLUMBING = new Set(["sessions", "devices", "auth_attempts", "password_resets", "status_checks", "status_incidents", "backups"]);

/**
 * Every table except sessions and devices, each one after the tables it points
 * at. A phone set up for the floor stays set up when the samples are put back.
 */
export function tableOrder(): Table[] {
  return (ordered ??= orderTables(PLUMBING));
}

/** Every table but the ones skipped, each after the tables it points at (backups use it with a shorter skip list). */
export function orderTables(skip: Set<string>): Table[] {
  const all: Table[] = [];
  for (const v of Object.values(schema) as unknown[]) {
    if (!is(v, PgTable)) continue;
    const c = getTableConfig(v);
    if (skip.has(c.name)) continue;
    all.push({ name: c.name, table: v, columns: c.columns.length, scoped: c.columns.some((col) => col.name === "org_id") });
  }
  const names = new Set(all.map((t) => t.name));
  const deps = new Map(
    all.map((t) => [t.name, new Set(getTableConfig(t.table).foreignKeys.map((fk) => getTableName(fk.reference().foreignTable)).filter((n) => n !== t.name && names.has(n)))]),
  );
  const out: Table[] = [];
  const done = new Set<string>();
  let left = all;
  while (left.length) {
    const ready = left.filter((t) => [...deps.get(t.name)!].every((d) => done.has(d)));
    if (!ready.length) throw new Error(`Circular foreign keys among ${left.map((t) => t.name).join(", ")}`);
    for (const t of ready) {
      out.push(t);
      done.add(t.name);
    }
    left = left.filter((t) => !done.has(t.name));
  }
  return out;
}

const orgIdOf = (t: PgTable) => (t as unknown as { orgId: PgColumn }).orgId;

export function hasImage(): boolean {
  return fs.existsSync(DEMO_SNAPSHOT);
}

let build: { at: number; id: string } | undefined;

/** Which build of the image this server carries: a short hash of the file, or null without one. */
export function imageBuild(): string | null {
  if (!hasImage()) return null;
  const at = fs.statSync(DEMO_SNAPSHOT).mtimeMs;
  if (build?.at !== at) build = { at, id: createHash("sha256").update(fs.readFileSync(DEMO_SNAPSHOT)).digest("hex").slice(0, 12) };
  return build.id;
}

/** The image as a database in memory, on the current schema, its dates moved to `asOf`. */
export async function openImage(asOf: string = today()) {
  if (!hasImage()) throw new Error(`Demo snapshot missing at ${DEMO_SNAPSHOT}. Run: npm run demo:snapshot`);
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const client = new PGlite({ loadDataDir: new Blob([fs.readFileSync(DEMO_SNAPSHOT)], { type: "application/gzip" }) });
  await client.waitReady;
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  // The image was built on some earlier day; bring its dates up to today.
  await rollForward(db as unknown as Db, asOf);
  return { client, db: db as unknown as Db };
}

export type Image = { asOf: string; rows: Map<string, Row[]> };

/** Every row of the image, table by table, its companies stamped as put back on `asOf`. */
export async function readImage(asOf: string = today()): Promise<Image> {
  const { client, db } = await openImage(asOf);
  try {
    const rows = new Map<string, Row[]>();
    for (const t of tableOrder()) rows.set(t.name, (await db.select().from(t.table)) as Row[]);
    const id = imageBuild() ?? undefined;
    for (const o of rows.get("orgs") ?? []) o.settings = { ...(o.settings as object), demoResetOn: asOf, demoImage: id };
    return { asOf, rows };
  } finally {
    await client.close();
  }
}

/** Swap ids anywhere in a value, ids kept inside JSON included. */
function swap(value: unknown, ids: Map<string, string>): unknown {
  if (!ids.size) return value;
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => swap(v, ids));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Row).map(([k, v]) => [k, swap(v, ids)]));
  }
  return value;
}

async function insertRows(tx: DbOrTx, t: Table, rows: Row[]) {
  // Stay well under the 65,535 parameters a statement may carry.
  const size = Math.max(1, Math.floor(30_000 / t.columns));
  for (let i = 0; i < rows.length; i += size) await tx.insert(t.table).values(rows.slice(i, i + size) as never);
}

/**
 * Put the sample companies back as the image has them; on an empty database
 * this is the first load. Every company the demo accounts belong to is
 * replaced: the samples by the image, anything else they made (practice
 * copies, extra companies) removed, unless someone else is also a member, in
 * which case only the demo accounts leave it. The demo people keep their ids,
 * so whoever is signed in stays signed in; their names and passwords come back.
 */
export async function putBackSamples(tx: DbOrTx, image: Image): Promise<{ companies: number; rows: number }> {
  const { orgs, users, memberships } = schema;
  const imageOrgs = image.rows.get("orgs") ?? [];
  const imagePeople = image.rows.get("users") ?? [];
  const sampleIds = imageOrgs.map((o) => o.id as string);

  // The demo people as this database knows them (matched by email: a rebuilt image has new ids).
  const emails = imagePeople.map((u) => u.email as string);
  const known = emails.length ? await tx.select({ id: users.id, email: users.email }).from(users).where(inArray(users.email, emails)) : [];
  const ids = new Map<string, string>();
  for (const u of imagePeople) {
    const k = known.find((x) => x.email === u.email);
    if (k && k.id !== u.id) ids.set(u.id as string, k.id);
  }
  const demoPeople = new Set(known.map((k) => k.id));

  // Companies they can reach that the image does not have.
  if (demoPeople.size) {
    const reach = await tx.select({ orgId: memberships.orgId, userId: memberships.userId }).from(memberships).where(inArray(memberships.orgId, tx.select({ id: memberships.orgId }).from(memberships).where(inArray(memberships.userId, [...demoPeople]))));
    const extra = [...new Set(reach.map((r) => r.orgId))].filter((id) => !sampleIds.includes(id));
    const shared = new Set(reach.filter((r) => !demoPeople.has(r.userId)).map((r) => r.orgId));
    const gone = extra.filter((id) => !shared.has(id));
    const leave = extra.filter((id) => shared.has(id));
    if (gone.length) await tx.delete(orgs).where(inArray(orgs.id, gone));
    if (leave.length) await tx.delete(memberships).where(and(inArray(memberships.orgId, leave), inArray(memberships.userId, [...demoPeople])));
  }

  // Samples still here: empty them, children first. The company row stays, so sessions keep pointing at it.
  const present = sampleIds.length ? (await tx.select({ id: orgs.id }).from(orgs).where(inArray(orgs.id, sampleIds))).map((o) => o.id) : [];
  if (present.length) {
    for (const t of [...tableOrder()].reverse()) if (t.scoped) await tx.delete(t.table).where(inArray(orgIdOf(t.table), present));
  }

  for (const o of imageOrgs) {
    const { id, ...rest } = swap(o, ids) as Row;
    await tx
      .insert(orgs)
      .values({ id, ...rest } as never)
      .onConflictDoUpdate({ target: orgs.id, set: rest as never });
  }
  for (const u of imagePeople) {
    const row = swap(u, ids) as Row;
    await tx
      .insert(users)
      .values(row as never)
      .onConflictDoUpdate({ target: users.id, set: { name: row.name, passwordHash: row.passwordHash } as never });
  }
  let rows = imageOrgs.length + imagePeople.length;
  for (const t of tableOrder()) {
    if (!t.scoped) continue;
    const list = (image.rows.get(t.name) ?? []).map((r) => swap(r, ids) as Row);
    await insertRows(tx, t, list);
    rows += list.length;
  }
  return { companies: imageOrgs.length, rows };
}

type Stamped = { id: string; settings: schema.OrgSettings };

async function stamped(db: DbOrTx): Promise<Stamped[]> {
  return db.select({ id: schema.orgs.id, settings: schema.orgs.settings }).from(schema.orgs).where(sql`${schema.orgs.settings}->>'demoBuiltOn' is not null`);
}

/**
 * What the shared database needs now: the night's put-back (once a day after
 * PUT_BACK_HOUR, at once when a day was missed, and at once when the server
 * carries a newer build of the image than the one the samples came from), a
 * roll forward (the date changed since the samples were last moved), or nothing.
 */
export function samplesDue(companies: Stamped[], now: Date = new Date(), carried: string | null = null): "put-back" | "roll" | null {
  if (!companies.length) return null;
  const day = today();
  const samples = companies.filter((c) => !c.settings.practiceOf);
  if (samples.length) {
    const reset = samples.map((c) => c.settings.demoResetOn ?? "").sort()[0];
    if (reset < addDays(day, -1) || (reset < day && now.getHours() >= PUT_BACK_HOUR)) return "put-back";
    // A deploy brought a new image (new screens, new sample data): no reason to wait for the night.
    if (carried && samples.some((c) => c.settings.demoImage !== carried)) return "put-back";
  }
  return companies.some((c) => (c.settings.demoBuiltOn ?? day) < day) ? "roll" : null;
}

/** Move each company forward from its own stamp to today. */
async function rollAll(tx: DbOrTx, companies: Stamped[]) {
  const day = today();
  const byStamp = new Map<string, string[]>();
  for (const c of companies) {
    const s = c.settings.demoBuiltOn;
    if (s && s < day) byStamp.set(s, [...(byStamp.get(s) ?? []), c.id]);
  }
  for (const group of byStamp.values()) await rollForward(tx, day, group);
}

/**
 * Do whatever the shared database needs today. Every instance may call it;
 * the lock lets one do the work and the rest find nothing left to do.
 */
export async function keepSamplesFresh(db: Db, opts: { force?: boolean } = {}): Promise<"put-back" | "roll" | null> {
  const carried = imageBuild();
  const due = opts.force ? "put-back" : samplesDue(await stamped(db), new Date(), carried);
  if (!due) return null;
  const image = due === "put-back" && hasImage() ? await readImage() : null;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_SAMPLES})`);
    const companies = await stamped(tx);
    const now = opts.force && image ? "put-back" : samplesDue(companies, new Date(), carried);
    if (now === "put-back" && image) {
      await putBackSamples(tx, image);
      return "put-back";
    }
    if (now) await rollAll(tx, companies);
    return now ? "roll" : null;
  });
}
