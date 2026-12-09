import { notFound } from "next/navigation";
import { eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { memberships, orgs, sessions, users } from "@/lib/db/schema";
import { Card, PageHeader } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select, Textarea } from "@/components/ui/fields";
import { EDITIONS, EDITION_INFO, editionPrice } from "@/lib/editions";
import { fmtPrice } from "@/lib/pricing";
import { fmtDate } from "@/lib/money";
import { accessFor } from "@/modules/billing/access";
import { paymentsConfigured } from "@/modules/billing/service";
import { operatorBillingAction, operatorPersonAction } from "@/modules/ops/actions";

const day = (d: Date | null | undefined) => (d ? fmtDate(d.toISOString().slice(0, 10)) : "");

/** One company: its version and billing, set by hand where needed, and help for its people. */
export default async function OperatorCompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const db = await getDb();
  const [org] = await db.select().from(orgs).where(eq(orgs.id, id));
  if (!org) notFound();
  const a = await accessFor(db, id, org.settings);
  const r = a.row;
  const people = await db
    .select({ id: users.id, name: users.name, email: users.email, role: memberships.role, twoFactor: users.totpEnabledAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, id));
  const ids = people.map((p) => p.id);
  const seen = ids.length
    ? await db
        .select({ userId: sessions.userId, at: sql<Date | null>`max(${sessions.lastSeenAt})`.mapWith(sessions.lastSeenAt) })
        .from(sessions)
        .where(inArray(sessions.userId, ids))
        .groupBy(sessions.userId)
    : [];
  const lastSeen = (uid: string) => seen.find((s) => s.userId === uid)?.at ?? null;
  const form = (what: string, children: React.ReactNode, label: string) => (
    <ActionForm action={operatorBillingAction} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="orgId" value={id} />
      <input type="hidden" name="what" value={what} />
      {children}
      <SubmitButton variant="secondary" size="sm">
        {label}
      </SubmitButton>
    </ActionForm>
  );
  return (
    <>
      <PageHeader
        title={org.name}
        description={`${a.edition ? EDITION_INFO[a.edition].label : "No version"} · ${a.state === "locked" ? `read-only: ${a.why}` : a.state === "trial" ? `trial, ${a.daysLeft} days left` : "open"}${a.note ? ` · ${a.note}` : ""}`}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Version and billing">
          <dl className="mb-4 grid grid-cols-[150px_1fr] gap-y-1 text-sm">
            <dt className="text-ink-3">Signed up</dt>
            <dd>{day(org.createdAt)}</dd>
            <dt className="text-ink-3">Billing</dt>
            <dd>{r?.status === "manual" ? `Paid outside Kitwise${r.manualUntil ? `, to ${fmtDate(r.manualUntil)}` : ""}` : (r?.status ?? "")}</dd>
            <dt className="text-ink-3">Trial ends</dt>
            <dd>{day(r?.trialEndsAt)}</dd>
            <dt className="text-ink-3">Stripe</dt>
            <dd>{r?.stripeSubscriptionId ? `${r.stripeSubscriptionId}${r.priceMonthly ? `, ${fmtPrice(Number(r.priceMonthly))} a month` : ""}${r.currentPeriodEnd ? `, paid to ${day(r.currentPeriodEnd)}` : ""}${r.cancelAtPeriodEnd ? ", cancels then" : ""}` : "none"}</dd>
            <dt className="text-ink-3">Free until</dt>
            <dd>{r?.compUntil ? fmtDate(r.compUntil) : ""}</dd>
            <dt className="text-ink-3">Running since</dt>
            <dd>{day(r?.goLiveAt)}</dd>
            <dt className="text-ink-3">Go-live guarantee</dt>
            <dd>{r?.guaranteeAt ? `applied ${day(r.guaranteeAt)}` : "not applied"}</dd>
          </dl>
          <div className="space-y-3">
            {form(
              "edition",
              <Select name="edition" defaultValue={a.edition ?? "everything"} className="h-8 py-0">
                {EDITIONS.map((e) => (
                  <option key={e} value={e}>
                    {EDITION_INFO[e].label} ({fmtPrice(editionPrice(e))})
                  </option>
                ))}
              </Select>,
              "Set version",
            )}
            {form("manual", <Input name="until" type="date" className="h-8 w-40" aria-label="Paid to" />, "Paid outside Kitwise (to, optional)")}
            {r?.status === "manual" ? form("stripe", null, "Back to the trial or Stripe") : null}
            {form("trial", <Input name="days" type="number" min="1" max="365" defaultValue="14" className="h-8 w-20" aria-label="Days" />, "Longer trial (days)")}
            {form("comp", <Input name="until" type="date" className="h-8 w-40" aria-label="Free until" />, "Free until (empty ends it)")}
            {!r?.guaranteeAt ? form("guarantee", null, paymentsConfigured() && r?.stripeSubscriptionId ? "Apply the guarantee (3 months off in Stripe)" : "Apply the guarantee (3 months free)") : null}
            {form("note", <Textarea name="note" rows={2} defaultValue={r?.note ?? ""} className="w-72" aria-label="Note" />, "Save note")}
          </div>
        </Card>
        <Card title="People" padded={false}>
          <table className="data">
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Two-factor</th>
                <th>Last seen</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.id}>
                  <td>
                    {p.name}
                    <div className="text-xs text-ink-3">{p.email}</div>
                  </td>
                  <td>{p.role}</td>
                  <td>{p.twoFactor ? "on" : "off"}</td>
                  <td>{day(lastSeen(p.id))}</td>
                  <td>
                    <div className="flex flex-col items-end gap-1">
                      {(["reset", "temporary", "signout"] as const).map((what) => (
                        <ActionForm key={what} action={operatorPersonAction}>
                          <input type="hidden" name="orgId" value={id} />
                          <input type="hidden" name="userId" value={p.id} />
                          <input type="hidden" name="what" value={what} />
                          <button type="submit" className="text-xs text-brand hover:underline">
                            {what === "reset" ? "Email a reset link" : what === "temporary" ? "Temporary password" : "Sign out everywhere"}
                          </button>
                        </ActionForm>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
