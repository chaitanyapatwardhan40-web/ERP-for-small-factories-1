import { sql } from "drizzle-orm";
import type { Db, DbOrTx } from "./index";

/**
 * The database fence (migration 0008): work done for one company runs in a
 * transaction as the role kitwise_fenced with kitwise.org set to that
 * company, and Postgres row-level security then shows and accepts only that
 * company's rows, whatever the query asks for. It sits under the
 * application's own orgId checks, on the parts outsiders drive: the API, the
 * customer portal, the order page and the webhooks that come in.
 *
 * Where the role cannot be used (a database user without the right to create
 * or take it on), the work still runs, without the fence; fenceStatus() says so.
 * Call it with the database itself, never inside another transaction: the
 * role would outlast the inner one.
 */
const probes = new WeakMap<object, Promise<boolean>>();

async function probe(db: Db): Promise<boolean> {
  try {
    // "set local" ends with the transaction, so this one changes nothing.
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local role kitwise_fenced`);
    });
    return true;
  } catch {
    return false;
  }
}

export function fenceAvailable(db: Db): Promise<boolean> {
  let p = probes.get(db);
  if (!p) {
    p = probe(db);
    probes.set(db, p);
  }
  return p;
}

export async function fenced<T>(db: Db | DbOrTx, orgId: string, fn: (tx: DbOrTx) => Promise<T>): Promise<T> {
  const on = await fenceAvailable(db as Db);
  return (db as Db).transaction(async (tx) => {
    if (on) {
      await tx.execute(sql`select set_config('kitwise.org', ${orgId}, true)`);
      await tx.execute(sql`set local role kitwise_fenced`);
    }
    return fn(tx);
  });
}

export async function fenceStatus(db: Db): Promise<"on" | "off"> {
  return (await fenceAvailable(db)) ? "on" : "off";
}
