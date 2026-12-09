import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { desc, eq, lt, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { backups, orgs } from "@/lib/db/schema";
import { orderTables } from "@/lib/db/sample-image";

/**
 * Nightly backups of the whole database: every table as JSON, compressed and
 * encrypted with a key only the server holds (KITWISE_BACKUP_KEY, else
 * KITWISE_SECRET_KEY), kept 30 days in Vercel Blob or, without it, in a local
 * folder. A restore loads a file into an empty database; the drill restores
 * the newest one into a scratch database and checks every table's count.
 */
export const KEEP_DAYS = 30;

/** Sign-ins, guesses, logs and the service's own records are not company data. */
const SKIP = new Set(["sessions", "auth_attempts", "password_resets", "status_checks", "status_incidents", "backups", "api_requests", "webhook_deliveries"]);

const MAGIC = Buffer.from("KWB1");

export function backupKey(): Buffer | null {
  const secret = process.env.KITWISE_BACKUP_KEY || process.env.KITWISE_SECRET_KEY;
  return secret ? createHash("sha256").update(`kitwise-backup:${secret}`).digest() : null;
}

export function sealBackup(plain: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(gzipSync(plain)), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), data]);
}

export function openBackup(file: Buffer, key: Buffer): Buffer {
  if (!file.subarray(0, 4).equals(MAGIC)) throw new Error("Not a Kitwise backup.");
  const d = createDecipheriv("aes-256-gcm", key, file.subarray(4, 16));
  d.setAuthTag(file.subarray(16, 32));
  try {
    return gunzipSync(Buffer.concat([d.update(file.subarray(32)), d.final()]));
  } catch {
    throw new Error("The backup cannot be opened with this server's key.");
  }
}

type Payload = { v: 1; at: string; migrations: number; tables: Record<string, unknown[]> };

const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? (res as T[]) : ((res as { rows?: T[] }).rows ?? []));

/** Every table to back up, in the order a restore inserts them. */
export function backupTables() {
  return orderTables(SKIP);
}

export async function dumpDatabase(db: DbOrTx): Promise<{ payload: Payload; rows: number }> {
  const tables: Record<string, unknown[]> = {};
  let rows = 0;
  for (const t of backupTables()) {
    const [r] = rowsOf<{ data: unknown[] | string }>(await db.execute(sql`select coalesce(json_agg(t), '[]'::json) as data from ${sql.identifier(t.name)} t`));
    const data = typeof r?.data === "string" ? (JSON.parse(r.data) as unknown[]) : (r?.data ?? []);
    tables[t.name] = data;
    rows += data.length;
  }
  const [m] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`).catch(() => [{ n: 0 }]));
  return { payload: { v: 1, at: new Date().toISOString(), migrations: Number(m?.n ?? 0), tables }, rows };
}

/** Load a backup into an empty database that already has the schema: each table after the ones it points at. */
export async function restoreInto(target: DbOrTx, file: Buffer, key: Buffer): Promise<{ tables: number; rows: number }> {
  const payload = JSON.parse(openBackup(file, key).toString("utf8")) as Payload;
  const [has] = rowsOf<{ n: number }>(await target.execute(sql`select count(*)::int as n from orgs`));
  if (Number(has?.n ?? 0) > 0) throw new Error("Restore into an empty database: this one already has companies.");
  let rows = 0;
  let tables = 0;
  for (const t of backupTables()) {
    const list = (payload.tables[t.name] ?? []) as Record<string, unknown>[];
    if (!list.length) continue;
    const cols = rowsOf<{ c: string }>(await target.execute(sql`select column_name as c from information_schema.columns where table_schema = 'public' and table_name = ${t.name}`)).map((r) => r.c);
    // Only the columns the backup has: a newer schema fills the rest with its defaults.
    const present = cols.filter((c) => c in list[0]);
    const colSql = sql.join(present.map((c) => sql.identifier(c)), sql`, `);
    for (let i = 0; i < list.length; i += 1000) {
      const chunk = JSON.stringify(list.slice(i, i + 1000));
      await target.execute(sql`insert into ${sql.identifier(t.name)} (${colSql}) select ${colSql} from json_populate_recordset(null::${sql.identifier(t.name)}, ${chunk}::json)`);
    }
    rows += list.length;
    tables++;
  }
  return { tables, rows };
}

/** Where backups go: private Vercel Blob when the site has it, else a folder beside the embedded database. */
export type BackupStore = { put(name: string, data: Buffer): Promise<string>; get(pathname: string): Promise<Buffer>; del(pathname: string): Promise<void>; where: string };

export function backupStore(): BackupStore {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    return {
      where: "Vercel Blob",
      async put(name, data) {
        const { put } = await import("@vercel/blob");
        try {
          return (await put(`kitwise-backups/${name}`, data, { access: "private", addRandomSuffix: true, contentType: "application/octet-stream" })).pathname;
        } catch {
          // A public store: the file is encrypted, and its address is never shown.
          return (await put(`kitwise-backups/${name}`, data, { access: "public", addRandomSuffix: true, contentType: "application/octet-stream" })).url;
        }
      },
      async get(pathname) {
        if (/^https?:\/\//.test(pathname)) return Buffer.from(await (await fetch(pathname)).arrayBuffer());
        const { get } = await import("@vercel/blob");
        const r = await get(pathname, { access: "private" });
        if (!r?.stream) throw new Error("The backup file is missing from storage.");
        return Buffer.from(await new Response(r.stream).arrayBuffer());
      },
      async del(pathname) {
        const { del } = await import("@vercel/blob");
        await del(pathname).catch(() => null);
      },
    };
  }
  const dir = process.env.KITWISE_BACKUP_DIR ?? path.join(process.cwd(), ".data", "backups");
  return {
    where: dir,
    async put(name, data) {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      fs.writeFileSync(file, data);
      return file;
    },
    async get(file) {
      return fs.readFileSync(file);
    },
    async del(file) {
      fs.rmSync(file, { force: true });
    },
  };
}

/** The night's backup: written, recorded, and anything older than 30 days removed. */
export async function runBackup(db: Db, store: BackupStore = backupStore()) {
  const key = backupKey();
  const started = new Date();
  if (!key) {
    await db.insert(backups).values({ ok: false, error: "No backup key: set KITWISE_SECRET_KEY (or KITWISE_BACKUP_KEY) so backups can be encrypted." });
    return { ok: false as const, error: "no key" };
  }
  try {
    const { payload, rows } = await dumpDatabase(db);
    const file = sealBackup(Buffer.from(JSON.stringify(payload)), key);
    const name = `kitwise-${started.toISOString().replace(/[:.]/g, "-")}.kwb`;
    const pathname = await store.put(name, file);
    const [row] = await db
      .insert(backups)
      .values({ ok: true, pathname, bytes: file.length, tables: Object.keys(payload.tables).length, rows, sha256: createHash("sha256").update(file).digest("hex") })
      .returning();
    const old = await db.select().from(backups).where(lt(backups.createdAt, new Date(Date.now() - KEEP_DAYS * 86_400_000)));
    for (const b of old) {
      if (b.pathname) await store.del(b.pathname);
      await db.delete(backups).where(eq(backups.id, b.id));
    }
    return { ok: true as const, id: row.id, bytes: file.length, rows };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.insert(backups).values({ ok: false, error: error.slice(0, 500) });
    return { ok: false as const, error };
  }
}

/**
 * The restore drill: the newest good backup, restored into a scratch
 * database with the current schema, every table's count compared with the
 * file's. The result is kept on the backup.
 */
export async function restoreDrill(db: Db, store: BackupStore = backupStore()) {
  const [b] = await db.select().from(backups).where(eq(backups.ok, true)).orderBy(desc(backups.createdAt)).limit(1);
  if (!b?.pathname) return { ok: false, note: "No backup to restore yet." };
  const key = backupKey();
  if (!key) return { ok: false, note: "No backup key on this server." };
  const started = Date.now();
  let ok = false;
  let note = "";
  try {
    const file = await store.get(b.pathname);
    const payload = JSON.parse(openBackup(file, key).toString("utf8")) as Payload;
    const { createTestDb } = await import("@/lib/db");
    const scratch = await createTestDb();
    const r = await restoreInto(scratch, file, key);
    const wrong: string[] = [];
    for (const [name, list] of Object.entries(payload.tables)) {
      const [c] = rowsOf<{ n: number }>(await scratch.execute(sql`select count(*)::int as n from ${sql.identifier(name)}`));
      if (Number(c?.n ?? 0) !== list.length) wrong.push(`${name} ${c?.n ?? 0} of ${list.length}`);
    }
    const [companies] = await scratch.select({ n: sql<number>`count(*)::int` }).from(orgs);
    ok = wrong.length === 0;
    note = ok ? `${r.rows} rows in ${r.tables} tables, ${companies?.n ?? 0} companies, all counts match.` : `Counts differ: ${wrong.slice(0, 5).join("; ")}`;
  } catch (e) {
    note = e instanceof Error ? e.message : String(e);
  }
  const ms = Date.now() - started;
  await db.update(backups).set({ restoredAt: new Date(), restoreMs: ms, restoreOk: ok, restoreNote: note.slice(0, 500) }).where(eq(backups.id, b.id));
  return { ok, note, ms };
}

export async function recentBackups(db: DbOrTx, limit = 40) {
  return db.select().from(backups).orderBy(desc(backups.createdAt)).limit(limit);
}

/** When the last good backup was made, for the trust page. */
export async function lastBackup(db: DbOrTx): Promise<Date | null> {
  const [b] = await db.select({ at: backups.createdAt }).from(backups).where(eq(backups.ok, true)).orderBy(desc(backups.createdAt)).limit(1);
  return b?.at ?? null;
}

/** A drill is due when none has passed in 90 days: the morning job runs it then, and the operator can at any time. */
export async function drillDue(db: DbOrTx, now = new Date()): Promise<boolean> {
  const last = await lastDrill(db);
  return !last?.at || now.getTime() - last.at.getTime() > 90 * 86_400_000;
}

/** The last drill that passed, for the trust page and the operator's reminder (each quarter). */
export async function lastDrill(db: DbOrTx) {
  const [b] = await db.select({ at: backups.restoredAt, ok: backups.restoreOk, ms: backups.restoreMs }).from(backups).where(eq(backups.restoreOk, true)).orderBy(desc(backups.restoredAt)).limit(1);
  return b?.at ? b : null;
}
