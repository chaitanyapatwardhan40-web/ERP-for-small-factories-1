import Link from "@/components/ui/link";
import { eq } from "drizzle-orm";
import { requireOrg, can } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { orgs, WEBHOOK_EVENTS } from "@/lib/db/schema";
import { Badge, Card, PageHeader } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, Input, Select } from "@/components/ui/fields";
import { fmtDateTime } from "@/lib/money";
import { listApiKeys, recentApiCalls, RATE_PER_MINUTE } from "@/modules/api/keys";
import { EVENT_WORDS, listEndpoints, recentDeliveries } from "@/modules/api/webhooks";
import { createApiKeyAction, createEndpointAction, endpointAction, revokeApiKeyAction } from "@/modules/api/actions";

export const metadata = { title: "API and webhooks" };

/** Keys for the company's own systems to read and place orders, and the addresses its events are sent to. */
export default async function ApiSettingsPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
  const owner = can(ctx.role, "settings.edit");
  const [keys, endpoints, deliveries, calls] = await Promise.all([listApiKeys(db, ctx.orgId), listEndpoints(db, ctx.orgId), recentDeliveries(db, ctx.orgId), recentApiCalls(db, ctx.orgId)]);
  const practice = !!org?.settings.practiceOf;
  return (
    <>
      <PageHeader
        title="API and webhooks"
        description={
          <>
            For your own systems and the people who build them. How it works, with examples:{" "}
            <Link href="/developers" className="text-brand hover:underline">
              {appUrl()}/developers
            </Link>
            .
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card title="Keys">
            <p className="text-sm text-ink-2">
              A key lets a system read customers, products and stock, orders, shipments, invoices and purchase orders, and place orders and customers. Up to {RATE_PER_MINUTE} calls a minute each.{" "}
              {practice ? "This is a practice copy: its keys start kw_test_ and only see the copy." : "To try things first, make a practice copy in Settings; keys made there start kw_test_ and only see the copy."}
            </p>
            {keys.length ? (
              <table className="data mt-3">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Key</th>
                    <th>Can</th>
                    <th>Last used</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id} className={k.revokedAt ? "text-ink-3" : ""}>
                      <td>{k.name}</td>
                      <td className="font-mono text-xs">{k.prefix}…</td>
                      <td>{k.access === "write" ? "read and write" : "read"}</td>
                      <td className="text-xs">{k.revokedAt ? `revoked ${fmtDateTime(k.revokedAt)}` : k.lastUsedAt ? fmtDateTime(k.lastUsedAt) : "never"}</td>
                      <td className="text-right">
                        {!k.revokedAt && owner ? (
                          <form action={revokeApiKeyAction}>
                            <input type="hidden" name="id" value={k.id} />
                            <Button type="submit" variant="ghost" size="sm">
                              Revoke
                            </Button>
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {owner ? (
              <ActionForm action={createApiKeyAction} className="mt-3 flex flex-wrap items-end gap-2">
                <Field label="What will use it">
                  <Input name="name" placeholder="Warehouse app" required />
                </Field>
                <Field label="Can">
                  <Select name="access" defaultValue="write">
                    <option value="write">read and write</option>
                    <option value="read">read only</option>
                  </Select>
                </Field>
                <SubmitButton>Make a key</SubmitButton>
              </ActionForm>
            ) : null}
          </Card>
          <Card title="Recent calls" padded={false}>
            {calls.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Key</th>
                    <th>Call</th>
                    <th className="num">Answer</th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((c) => (
                    <tr key={c.id}>
                      <td className="text-xs">{fmtDateTime(c.at)}</td>
                      <td className="text-xs">{c.key}</td>
                      <td className="max-w-64 truncate font-mono text-xs">
                        {c.method} {c.path}
                      </td>
                      <td className="num">
                        <Badge tone={c.status < 300 ? "good" : c.status < 500 ? "warn" : "bad"}>{c.status}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">No calls yet.</p>
            )}
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Webhooks">
            <p className="text-sm text-ink-2">We send each event to these addresses as it happens, signed with the address&apos;s secret, and try again for a day if it does not answer.</p>
            {endpoints.map((e) => (
              <div key={e.id} className="mt-3 rounded border border-line p-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="break-all font-mono text-xs">{e.url}</div>
                    <div className="mt-1 text-xs text-ink-3">{e.events.join(", ")}</div>
                    {e.description ? <div className="text-xs text-ink-3">{e.description}</div> : null}
                  </div>
                  {e.active ? <Badge tone="good">on</Badge> : <Badge>off</Badge>}
                </div>
                {owner ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {(["test", e.active ? "off" : "on", "delete"] as const).map((op) => (
                      <ActionForm key={op} action={endpointAction}>
                        <input type="hidden" name="id" value={e.id} />
                        <input type="hidden" name="op" value={op} />
                        <SubmitButton variant={op === "delete" ? "ghost" : "secondary"} size="sm">
                          {op === "test" ? "Send a test" : op === "off" ? "Switch off" : op === "on" ? "Switch on" : "Remove"}
                        </SubmitButton>
                      </ActionForm>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
            {owner ? (
              <ActionForm action={createEndpointAction} className="mt-4 space-y-2 border-t border-line pt-3">
                <Field label="Address to send to">
                  <Input name="url" type="url" placeholder="https://example.com/kitwise-events" required />
                </Field>
                <div className="space-y-1">
                  {WEBHOOK_EVENTS.map((ev) => (
                    <label key={ev} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="event" value={ev} defaultChecked />
                      <span className="font-mono text-xs">{ev}</span>
                      <span className="text-ink-3">{EVENT_WORDS[ev]}</span>
                    </label>
                  ))}
                </div>
                <Field label="Note (optional)">
                  <Input name="description" />
                </Field>
                <SubmitButton variant="secondary">Add the address</SubmitButton>
              </ActionForm>
            ) : null}
          </Card>
          <Card title="Recent deliveries" padded={false}>
            {deliveries.length ? (
              <table className="data">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>To</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map(({ d, url }) => (
                    <tr key={d.id}>
                      <td>
                        <div className="font-mono text-xs">{d.eventType}</div>
                        <div className="text-xs text-ink-3">{fmtDateTime(d.createdAt)}</div>
                      </td>
                      <td className="max-w-48 truncate font-mono text-xs">{url}</td>
                      <td className="text-xs">
                        {d.status === "delivered" ? (
                          <Badge tone="good">{d.responseCode ?? "ok"}</Badge>
                        ) : d.status === "failed" ? (
                          <Badge tone="bad">gave up</Badge>
                        ) : (
                          <Badge tone="warn">{d.attempts ? `try ${d.attempts + 1} ${d.nextAttemptAt ? fmtDateTime(d.nextAttemptAt) : ""}` : "waiting"}</Badge>
                        )}
                        {d.lastError ? <div className="text-ink-3">{d.lastError}</div> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-sm text-ink-3">Nothing sent yet.</p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
