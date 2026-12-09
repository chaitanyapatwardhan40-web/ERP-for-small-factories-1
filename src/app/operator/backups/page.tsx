import { getDb } from "@/lib/db";
import { Badge, Card, PageHeader } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { fmtDateTime } from "@/lib/money";
import { backupKey, backupStore, KEEP_DAYS, lastDrill, recentBackups } from "@/modules/ops/backup";
import { backupNowAction, restoreDrillAction } from "@/modules/ops/actions";

/** Nightly backups and the restore drill, due each quarter. */
export default async function OperatorBackupsPage() {
  const db = await getDb();
  const [list, drill] = await Promise.all([recentBackups(db), lastDrill(db)]);
  const key = !!backupKey();
  const store = backupStore();
  const due = !drill?.at || new Date().getTime() - drill.at.getTime() > 90 * 86_400_000;
  return (
    <>
      <PageHeader
        title="Backups"
        description={`Every night with the morning job, encrypted, kept ${KEEP_DAYS} days in ${store.where === "Vercel Blob" ? "Vercel Blob" : "a folder on this server"}.${drill?.at ? ` Last restore drill ${fmtDateTime(drill.at)}, ${((drill.ms ?? 0) / 1000).toFixed(1)} s.` : " No restore drill yet."}`}
      />
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card title="Now">
          <div className="space-y-2 text-sm">
            {!key ? <p className="text-bad">No key: set KITWISE_SECRET_KEY (or KITWISE_BACKUP_KEY) in the environment. Backups cannot run without one.</p> : null}
            {store.where !== "Vercel Blob" ? <p className="text-warn">Without Vercel Blob (BLOB_READ_WRITE_TOKEN) backups stay on this server, which a serverless host throws away. Connect Blob storage.</p> : null}
            <ActionForm action={backupNowAction}>
              <SubmitButton variant="secondary" size="sm">
                Back up now
              </SubmitButton>
            </ActionForm>
            <ActionForm action={restoreDrillAction}>
              <SubmitButton variant={due ? undefined : "secondary"} size="sm">
                Run the restore drill{due ? " (due)" : ""}
              </SubmitButton>
            </ActionForm>
            <p className="text-xs text-ink-3">The drill restores the newest backup into a scratch database and checks every table&apos;s count. To restore for real into a new, empty database: npm run restore -- &lt;file&gt; with DATABASE_URL pointing at it.</p>
          </div>
        </Card>
      </div>
      <table className="data rounded border border-line bg-white">
        <thead>
          <tr>
            <th>When</th>
            <th>Result</th>
            <th className="num">Rows</th>
            <th className="num">Size</th>
            <th>Restore drill</th>
          </tr>
        </thead>
        <tbody>
          {list.map((b) => (
            <tr key={b.id}>
              <td>{fmtDateTime(b.createdAt)}</td>
              <td>{b.ok ? <Badge tone="good">ok</Badge> : <span className="text-xs text-bad">{b.error}</span>}</td>
              <td className="num">{b.rows ?? ""}</td>
              <td className="num">{b.bytes ? `${Math.round(b.bytes / 1024)} KB` : ""}</td>
              <td className="text-xs">{b.restoredAt ? `${b.restoreOk ? "passed" : "failed"} ${fmtDateTime(b.restoredAt)}${b.restoreNote ? `: ${b.restoreNote}` : ""}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
