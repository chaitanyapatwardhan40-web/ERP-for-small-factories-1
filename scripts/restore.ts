/**
 * Restore a nightly backup into an empty database: the disaster drill done
 * for real. Point DATABASE_URL at a new, empty Postgres database, set the
 * same KITWISE_SECRET_KEY (or KITWISE_BACKUP_KEY) the site had, and run
 *
 *   npm run restore -- path/to/kitwise-2026-12-08T07-00-00-000Z.kwb
 *
 * The schema is created first (the migrations), then every table is loaded.
 * Then point the site's DATABASE_URL at the new database and redeploy.
 */
import fs from "node:fs";

async function main() {
  const file = process.argv[2];
  if (!file || !fs.existsSync(file)) {
    console.error("Give the backup file: npm run restore -- <file.kwb>");
    process.exit(1);
  }
  process.env.KITWISE_SEED = "";
  const { getDb } = await import("@/lib/db");
  const { backupKey, restoreInto } = await import("@/modules/ops/backup");
  const key = backupKey();
  if (!key) {
    console.error("Set KITWISE_SECRET_KEY (or KITWISE_BACKUP_KEY) to the value the site had when the backup was made.");
    process.exit(1);
  }
  const started = Date.now();
  const db = await getDb();
  const r = await restoreInto(db, fs.readFileSync(file), key);
  console.log(`Restored ${r.rows} rows in ${r.tables} tables in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
