import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { isDemo, sharedSamples } from "@/lib/env";

export const metadata = { title: "Status" };
export const dynamic = "force-dynamic";

async function check() {
  const started = Date.now();
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    return { ok: true, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, ms: Date.now() - started, error: e instanceof Error ? e.message : String(e) };
  }
}

export default async function StatusPage() {
  const db = await check();
  let version = "0.0.0";
  try {
    version = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")).version ?? version;
  } catch {}
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null;
  const rows: [string, React.ReactNode][] = [
    ["Application", <span key="a" className={db.ok ? "text-good" : "text-bad"}>{db.ok ? "Operational" : "Degraded"}</span>],
    ["Database", <span key="d" className={db.ok ? "text-good" : "text-bad"}>{db.ok ? `Reachable · ${db.ms} ms` : `Unreachable · ${db.error}`}</span>],
    ["Mode", isDemo() ? "Demo workspace (sample company, resets)" : sharedSamples() ? "Demo on a shared database (sample companies put back every night)" : "Production"],
    ["Version", `${version}${sha ? ` · ${sha}` : ""}`],
    ["Checked", new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC"],
  ];
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-semibold tracking-tight">Status</h1>
      <p className="mt-2 text-sm text-ink-2">Live checks, run when this page is opened. Incidents and maintenance are announced here and in the app.</p>
      <dl className="mt-6 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 rounded-md border border-line bg-white p-5 text-sm shadow-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-3">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-xs text-ink-3">Backups run nightly and are kept 30 days; a restore is rehearsed every quarter. Scheduled maintenance is announced a week ahead.</p>
    </div>
  );
}
