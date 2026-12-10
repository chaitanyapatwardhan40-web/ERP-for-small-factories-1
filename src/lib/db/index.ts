import path from "node:path";
import fs from "node:fs";
import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import { databaseUrl, directDatabaseUrl, isDemo, seedsSampleCompany, sharedSamples } from "@/lib/env";
import * as schema from "./schema";
import { DEMO_SNAPSHOT, MIGRATIONS } from "./files";

export type Schema = typeof schema;
/** Either driver (PGlite in dev/test, postgres-js in production). */
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export type Tx = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;
/** Anything that can run queries: the database or an open transaction. */
export type DbOrTx = Db | Tx;

export { DEMO_SNAPSHOT };
/** Advisory lock keys so several instances starting at once do not race. */
const LOCK_MIGRATE = 727271;
const LOCK_SEED = 727272;
/** How often each instance asks whether the shared sample companies need moving forward or putting back. */
const SAMPLES_CHECK_MS = 10 * 60_000;

type Holder = { db?: Db; client?: PGlite; ready?: Promise<Db>; samplesCheckedAt?: number; freshening?: Promise<void> };
const holder: Holder = ((globalThis as unknown as { __kitwiseDb?: Holder }).__kitwiseDb ??= {});

async function createPostgres(url: string): Promise<Db> {
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const postgres = (await import("postgres")).default;

  if (process.env.KITWISE_AUTO_MIGRATE !== "0") {
    // Apply pending migrations under a lock, on a dedicated connection that
    // bypasses the pooler: the lock lives as long as that one connection.
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    // Notices ("policy ... does not exist, skipping") are expected while migrating; they are not errors.
    const one = postgres(directDatabaseUrl() ?? url, { max: 1, prepare: false, onnotice: () => {} });
    try {
      await one`select pg_advisory_lock(${LOCK_MIGRATE})`;
      await migrate(drizzle({ client: one, schema }), { migrationsFolder: MIGRATIONS });
      await one`select pg_advisory_unlock(${LOCK_MIGRATE})`;
    } finally {
      await one.end();
    }
  }

  const client = postgres(url, { max: 5, prepare: false });
  const db = drizzle({ client, schema }) as unknown as Db;

  if (seedsSampleCompany()) {
    // Load the sample companies into a database that has none, once, atomically:
    // copied from the bundled image in bulk, or seeded when there is none. A
    // company someone signed up before the samples were switched on stays as it is.
    const companies = async (q: DbOrTx) =>
      (await q.select({ n: sql<number>`count(*)::int` }).from(schema.orgs).where(sql`${schema.orgs.settings}->>'demoBuiltOn' is not null`))[0].n;
    if ((await companies(db)) === 0) {
      const { hasImage, readImage, putBackSamples } = await import("./sample-image");
      const image = hasImage() ? await readImage() : null;
      await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_SEED})`);
        if ((await companies(tx)) > 0) return;
        if (image) await putBackSamples(tx, image);
        else await (await import("./seed")).seedDemo(tx);
      });
    }
  }
  return db;
}

async function createDb(): Promise<Db> {
  const url = databaseUrl();
  if (url) return createPostgres(url);

  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");

  if (isDemo()) {
    // In-memory database restored from the bundled snapshot, its dates moved
    // to today. Nothing is written to disk, so this runs on read-only,
    // serverless filesystems.
    const { openImage } = await import("./sample-image");
    const { client, db } = await openImage();
    holder.client = client;
    return db;
  }

  // Embedded Postgres on disk. Data lives in ./.data/pglite; tests use memory.
  const dataDir = process.env.PGLITE_DATA_DIR ?? path.join(process.cwd(), ".data", "pglite");
  if (dataDir !== "memory://") fs.mkdirSync(dataDir, { recursive: true });
  const client = new PGlite(dataDir === "memory://" ? undefined : dataDir);
  await client.waitReady;
  holder.client = client;
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  // Flush the embedded database to disk on shutdown so nothing is lost on a
  // kill signal (PGlite writes lazily).
  if (dataDir !== "memory://") {
    const flush = () => client.close().catch(() => undefined).finally(() => process.exit(0));
    process.once("SIGTERM", flush);
    process.once("SIGINT", flush);
  }
  return db as unknown as Db;
}

/** The application database. Cached across hot reloads. */
export async function getDb(): Promise<Db> {
  const db = holder.db ?? (await connect());
  if (sharedSamples() && Date.now() - (holder.samplesCheckedAt ?? 0) > SAMPLES_CHECK_MS) await freshen(db);
  return db;
}

/**
 * On a shared demo database, move the sample companies to today and put them
 * back each night. A failure is logged and tried again on a later request.
 */
async function freshen(db: Db) {
  holder.samplesCheckedAt = Date.now();
  holder.freshening ??= (async () => {
    try {
      const { keepSamplesFresh } = await import("./sample-image");
      await keepSamplesFresh(db);
    } catch (e) {
      console.error("Could not bring the sample companies up to date:", e);
    } finally {
      holder.freshening = undefined;
    }
  })();
  await holder.freshening;
}

function connect(): Promise<Db> {
  holder.ready ??= createDb().then(
    (db) => {
      holder.db = db;
      return db;
    },
    (e) => {
      holder.ready = undefined; // let the next request retry
      throw e;
    },
  );
  return holder.ready;
}

/** The embedded client behind getDb(), when the app runs on PGlite. */
export function getEmbeddedClient(): PGlite | undefined {
  return holder.client;
}

/** A throwaway in-memory database with migrations applied (tests). */
export async function createTestDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const client = new PGlite();
  await client.waitReady;
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  return db as unknown as Db;
}

export { schema };
