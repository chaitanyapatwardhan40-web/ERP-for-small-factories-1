import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { isDemo, sharedSamples } from "@/lib/env";
import { fmtDateTime } from "@/lib/money";
import { incidents, uptimeByDay } from "@/modules/ops/status";
import { lastBackup, lastDrill } from "@/modules/ops/backup";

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
  const conn = db.ok ? await getDb() : null;
  const [up, list, drill, last] = conn ? await Promise.all([uptimeByDay(conn, 90), incidents(conn, 90), lastDrill(conn), lastBackup(conn)]) : [null, [], null, null];
  // Said only while true: a copy in the last two days.
  const backedUp = last && Date.now() - last.getTime() < 2 * 86_400_000;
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
      <p className="mt-2 text-sm text-ink-2">Live checks, run when this page is opened; uptime from a monitor that calls every few minutes. Incidents and maintenance are announced here.</p>
      <dl className="mt-6 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 rounded-md border border-line bg-white p-5 text-sm shadow-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-3">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {up?.since ? (
        <section className="mt-6">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold">Uptime, last 90 days</h2>
            <span className="text-sm tabular-nums text-ink-2">{up.pct != null ? `${up.pct.toFixed(2)}%` : ""}</span>
          </div>
          <div className="mt-2 flex h-8 items-end gap-px" aria-label="Uptime by day">
            {up.days.map((d) => (
              <span
                key={d.day}
                title={`${d.day}: ${d.pct == null ? "not checked" : `${d.pct.toFixed(1)}%`}`}
                className={`h-full flex-1 rounded-[1px] ${d.pct == null ? "bg-line" : d.pct >= 99.5 ? "bg-good" : d.pct >= 95 ? "bg-warn" : "bg-bad"}`}
              />
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-ink-3">
            <span>90 days ago</span>
            <span>today</span>
          </div>
        </section>
      ) : null}
      <section className="mt-6">
        <h2 className="text-sm font-semibold">Incidents, last 90 days</h2>
        {list.length ? (
          <ul className="mt-2 space-y-3">
            {list.map((i) => (
              <li key={i.id} className="rounded-md border border-line bg-white p-4 text-sm">
                <div className="font-medium">
                  {i.title} <span className={`ml-1 text-xs ${i.resolvedAt ? "text-good" : i.impact === "major" ? "text-bad" : "text-warn"}`}>{i.resolvedAt ? "resolved" : i.status}</span>
                </div>
                <ul className="mt-1 space-y-0.5 text-ink-2">
                  {[...i.updates].reverse().map((u, n) => (
                    <li key={n}>
                      <span className="text-xs text-ink-3">{fmtDateTime(new Date(u.at))}</span> {u.text}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-ink-3">None.</p>
        )}
      </section>
      <p className="mt-4 text-xs text-ink-3">
        {backedUp ? `Backups run nightly, encrypted, and are kept 30 days${drill?.at ? `; the last restore drill passed on ${fmtDateTime(drill.at)}` : ""}.` : ""} Scheduled maintenance is announced a week ahead. How data is kept and who can see it:{" "}
        <a href="/trust" className="text-brand hover:underline">
          trust
        </a>
        .
      </p>
    </div>
  );
}
