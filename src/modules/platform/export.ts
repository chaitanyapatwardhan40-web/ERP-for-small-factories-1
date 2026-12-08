import fs from "node:fs";
import path from "node:path";
import { eq, getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import Papa from "papaparse";
import { strToU8, zipSync } from "fflate";
import type { DbOrTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { memberships, users } from "@/lib/db/schema";
import { audit } from "@/lib/audit";

/** Columns that never leave the building, whatever table they sit in. */
const SECRET = /password|token|secret|hash/i;
/** Plumbing, not the company's records: sign-ins, the phones set up for the floor, portal sign-in links, and the logs of API calls, webhook deliveries and events received. */
const EXCLUDED = new Set(["sessions", "devices", "portal_links", "api_requests", "webhook_deliveries", "inbound_events"]);

/** Every table that belongs to a company: the ones with an org_id column. */
export function orgTables(): { name: string; table: PgTable; columns: string[] }[] {
  const out: { name: string; table: PgTable; columns: string[] }[] = [];
  for (const v of Object.values(schema) as unknown[]) {
    if (!is(v, PgTable)) continue;
    const table = v as PgTable;
    const columns = Object.keys(getTableColumns(table));
    const name = getTableName(table);
    if (columns.includes("orgId") && !EXCLUDED.has(name)) out.push({ name, table, columns });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function plain(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (v && typeof v === "object") return JSON.stringify(v);
  return v;
}

function schemaVersion() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8"));
    const last = j.entries?.[j.entries.length - 1];
    return last?.tag ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Everything a company holds, as one zip: a CSV and a JSON file per table,
 * the people with access (without credentials), and a manifest with counts.
 * Built in memory; a small business's whole history is a few megabytes.
 */
export async function exportEverything(db: DbOrTx, actor: { orgId: string; userId: string }, orgName: string) {
  const files: Record<string, Uint8Array> = {};
  const counts: Record<string, number> = {};
  for (const { name, table, columns } of orgTables()) {
    const col = (table as unknown as Record<string, unknown>).orgId as Parameters<typeof eq>[0];
    const rows = (await db.select().from(table).where(eq(col, actor.orgId))) as Record<string, unknown>[];
    const keep = columns.filter((c) => !SECRET.test(c));
    const flat = rows.map((r) => Object.fromEntries(keep.map((c) => [c, plain(r[c])])));
    counts[name] = flat.length;
    files[`csv/${name}.csv`] = strToU8(Papa.unparse(flat, { columns: keep }));
    files[`json/${name}.json`] = strToU8(JSON.stringify(rows.map((r) => Object.fromEntries(keep.map((c) => [c, r[c]]))), null, 1));
  }
  const people = await db
    .select({ id: users.id, email: users.email, name: users.name, role: memberships.role, createdAt: users.createdAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, actor.orgId));
  counts.people = people.length;
  files["csv/people.csv"] = strToU8(Papa.unparse(people.map((p) => ({ ...p, createdAt: plain(p.createdAt) }))));
  files["json/people.json"] = strToU8(JSON.stringify(people, null, 1));
  const manifest = {
    company: orgName,
    exportedAt: new Date().toISOString(),
    schemaVersion: schemaVersion(),
    format: "One CSV and one JSON file per table. Ids are UUIDs and link the files to each other (customer_id → customers.id). Money and quantities are decimal strings. Dates are ISO 8601.",
    tables: counts,
  };
  files["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  files["README.txt"] = strToU8(
    `Kitwise export for ${orgName}\n\nThis archive holds everything the company has recorded, as plain files you can open anywhere.\n\ncsv/   one spreadsheet per table\njson/  the same rows with full types\nmanifest.json  what was exported and when\n\nCredentials are never included. Questions: see the data promise on the pricing page.\n`,
  );
  const zip = zipSync(files, { level: 6 });
  await audit(db, { ...actor, action: "org.export", entityType: "org", entityId: actor.orgId, data: { tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0) } });
  return { zip, manifest };
}
