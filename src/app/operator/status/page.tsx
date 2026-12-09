import { getDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { fenceStatus } from "@/lib/db/fence";
import { Badge, Card, PageHeader } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select, Textarea } from "@/components/ui/fields";
import { fmtDateTime } from "@/lib/money";
import { INCIDENT_STATUSES } from "@/lib/db/schema";
import { incidents, uptimeByDay } from "@/modules/ops/status";
import { openIncidentAction, updateIncidentAction } from "@/modules/ops/actions";

/** The status page's other half: incidents written here, uptime from the monitor's checks. */
export default async function OperatorStatusPage() {
  const db = await getDb();
  const [up, list, fence] = await Promise.all([uptimeByDay(db, 30), incidents(db, 90), fenceStatus(db)]);
  return (
    <>
      <PageHeader title="Status" description={up.since ? `Uptime over 30 days: ${up.pct?.toFixed(2) ?? "–"}%. Checks since ${fmtDateTime(up.since)}.` : "No checks yet: set up an uptime monitor."} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Uptime monitor">
          <div className="space-y-2 text-sm text-ink-2">
            <p>
              Point any uptime monitor (UptimeRobot and Better Stack have free plans) at <span className="font-mono text-ink">{appUrl()}/api/health</span>, every five minutes, alerting your email
              or phone. Each answer is written down once a minute; a ten-minute stretch with none counts as down on the status page.
            </p>
            <p>
              Database fence: <Badge tone={fence === "on" ? "good" : "warn"}>{fence}</Badge>{" "}
              {fence === "on" ? "the API, the portal, the order page and incoming webhooks run under row-level security." : "this database user cannot take on the fenced role; the application's own checks still apply."}
            </p>
          </div>
        </Card>
        <Card title="New incident">
          <ActionForm action={openIncidentAction} className="space-y-2">
            <Input name="title" placeholder="What is wrong, in a line" required />
            <Select name="impact" defaultValue="minor">
              <option value="minor">Minor: slow, or one part not working</option>
              <option value="major">Major: Kitwise is down</option>
            </Select>
            <Textarea name="text" rows={2} placeholder="What people see and what you are doing" required />
            <SubmitButton size="sm">Post on the status page</SubmitButton>
          </ActionForm>
        </Card>
      </div>
      <h2 className="mb-2 mt-6 text-sm font-semibold">Incidents, last 90 days</h2>
      <div className="space-y-3">
        {list.length ? null : <p className="text-sm text-ink-3">None.</p>}
        {list.map((i) => (
          <Card key={i.id} title={`${i.title}${i.resolvedAt ? " (resolved)" : ""}`}>
            <ul className="mb-3 space-y-1 text-sm">
              {i.updates.map((u, n) => (
                <li key={n}>
                  <span className="text-xs text-ink-3">
                    {fmtDateTime(new Date(u.at))} · {u.status}
                  </span>{" "}
                  {u.text}
                </li>
              ))}
            </ul>
            {!i.resolvedAt ? (
              <ActionForm action={updateIncidentAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="id" value={i.id} />
                <Select name="status" defaultValue="resolved" className="h-8 w-36 py-0">
                  {INCIDENT_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
                <Input name="text" placeholder="What changed" required className="h-8 flex-1" />
                <SubmitButton variant="secondary" size="sm">
                  Add update
                </SubmitButton>
              </ActionForm>
            ) : null}
          </Card>
        ))}
      </div>
    </>
  );
}
