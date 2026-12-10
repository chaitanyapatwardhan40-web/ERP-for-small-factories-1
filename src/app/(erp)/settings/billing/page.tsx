import Link from "@/components/ui/link";
import { eq } from "drizzle-orm";
import { requireOrg, can } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { Badge, Card, PageHeader } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { EDITION_INFO, PLAN, editionPrice } from "@/lib/editions";
import { fmtPrice, PRICING, SUPPORT } from "@/lib/pricing";
import { fmtDate } from "@/lib/money";
import { goLiveDate, goLiveDeadline } from "@/modules/billing/access";
import { paymentsConfigured } from "@/modules/billing/service";
import { cancelSubscriptionAction, cardPortalAction, changeVersionAction, checkoutAction } from "@/modules/billing/actions";

const PLAN_LINE = `${EDITION_INFO[PLAN].includes}.`;

export const metadata = { title: "Billing" };

const day = (d: Date | null | undefined) => (d ? fmtDate(d.toISOString().slice(0, 10)) : "");

/** What the company pays for: the plan, the trial, the card, and the go-live guarantee. */
export default async function BillingPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const a = ctx.access;
  const owner = can(ctx.role, "billing.manage");
  const [org] = await db.select({ createdAt: orgs.createdAt }).from(orgs).where(eq(orgs.id, ctx.orgId));
  const row = a.row;
  const payments = paymentsConfigured();
  const subscribed = !!row?.stripeSubscriptionId && row.status !== "canceled";
  const live = row?.goLiveAt ?? (org ? await goLiveDate(db, ctx.orgId) : null);
  const deadline = org ? goLiveDeadline(org.createdAt) : null;

  if (a.status === "sample") {
    return (
      <>
        <PageHeader title="Billing" description="A sample company: open to everyone trying the demo, with every part and no bill." />
        <Card title="The plan">
          <p className="text-sm text-ink-2">
            A shop you sign up starts a {PRICING.trialDays}-day trial, then pays {fmtPrice()} a month for everyone in it. See{" "}
            <Link href="/pricing" className="text-brand hover:underline">
              pricing
            </Link>
            .
          </p>
        </Card>
      </>
    );
  }

  const stateLine =
    a.state === "locked"
      ? `Read-only. ${a.why ?? ""}`
      : a.practiceOf
        ? "A practice copy: it follows the real company's billing."
        : row?.status === "manual"
          ? `Paid outside Kitwise${row.manualUntil ? `, to ${fmtDate(row.manualUntil)}` : ""}.`
          : row?.status === "trialing" && !row.stripeSubscriptionId
            ? `Trial: ${a.daysLeft} day${a.daysLeft === 1 ? "" : "s"} left, to ${day(row.trialEndsAt)}.`
            : row?.status === "trialing"
              ? `Card on file: the first charge is on ${day(row.trialEndsAt)}.`
              : row?.status === "active"
                ? `Paying ${fmtPrice(Number(row.priceMonthly ?? editionPrice(row.edition)))} a month${row.currentPeriodEnd ? `; next charge ${day(row.currentPeriodEnd)}` : ""}.`
                : (a.note ?? "");

  return (
    <>
      <PageHeader title="Billing" description={stateLine} />
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card title="The plan">
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-medium">{EDITION_INFO[PLAN].label}</span>
                <span className="tabular-nums text-ink-2">{fmtPrice(editionPrice(PLAN))} a month</span>
                {a.edition === PLAN ? <Badge tone="good">your plan</Badge> : null}
              </div>
              <div className="text-xs text-ink-3">{PLAN_LINE} Everyone in the company, the shop floor included; nobody is charged by the seat.</div>
            </div>
            {owner && !a.practiceOf ? (
              <div className="flex gap-2">
                {a.edition !== PLAN && (row?.status === "trialing" && !subscribed ? a.state !== "locked" : subscribed) ? (
                  <ActionForm action={changeVersionAction} keep="all">
                    <input type="hidden" name="edition" value={PLAN} />
                    <SubmitButton variant="secondary" size="sm">
                      Move to this plan
                    </SubmitButton>
                  </ActionForm>
                ) : null}
                {payments && !subscribed && row?.status !== "manual" && (a.edition === PLAN || a.state === "locked") ? (
                  <ActionForm action={checkoutAction} keep="all">
                    <input type="hidden" name="edition" value={PLAN} />
                    <SubmitButton size="sm">{a.state === "locked" ? "Pay and open again" : "Add a card"}</SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
            ) : null}
          </div>
          {a.edition && a.edition !== PLAN ? (
            <p className="mt-3 text-sm text-ink-2">
              This company is on {EDITION_INFO[a.edition].label}, a version from before Kitwise was sold as one plan for shops. It keeps working as it is
              {subscribed ? " until you move it" : ""}.
            </p>
          ) : null}
          {!payments && row?.status !== "manual" ? (
            <p className="mt-3 text-sm text-warn">
              Card payments are not set up on this site yet. Write to{" "}
              <a href={`mailto:${SUPPORT.email}`} className="text-brand hover:underline">
                {SUPPORT.email}
              </a>{" "}
              to pay by invoice.
            </p>
          ) : null}
        </Card>
        <div className="space-y-4">
          {subscribed && owner ? (
            <Card title="Card and invoices">
              <div className="space-y-2 text-sm">
                {a.note ? <p className="text-warn">{a.note}</p> : null}
                <ActionForm action={cardPortalAction} keep="all">
                  <SubmitButton variant="secondary" className="w-full">
                    Change the card, see invoices
                  </SubmitButton>
                </ActionForm>
                <ActionForm action={cancelSubscriptionAction} keep="all">
                  <input type="hidden" name="cancel" value={row?.cancelAtPeriodEnd ? "0" : "1"} />
                  <SubmitButton variant={row?.cancelAtPeriodEnd ? "secondary" : "danger"} size="sm" className="w-full">
                    {row?.cancelAtPeriodEnd ? "Keep the subscription" : "Cancel at the end of the period"}
                  </SubmitButton>
                </ActionForm>
              </div>
            </Card>
          ) : null}
          <Card title="Go-live guarantee">
            <p className="text-sm text-ink-2">
              {live && deadline && live <= deadline
                ? `Running on Kitwise since ${day(live)}.`
                : row?.guaranteeAt
                  ? `Applied on ${day(row.guaranteeAt)}: the first three months are free.`
                  : deadline && new Date() < deadline
                    ? `If the company is not running on Kitwise by ${day(deadline)} (the first invoice from a shipment or a project), the first three months are free. It is applied on its own.`
                    : "Not running on Kitwise by the 30th day: the first three months are free, applied when you add a card."}
            </p>
          </Card>
          <Card title="Your data">
            <p className="text-sm text-ink-2">
              Export everything any time, open or read-only, from{" "}
              <Link href="/settings" className="text-brand hover:underline">
                Settings, Your data
              </Link>
              . Cancel any month.
            </p>
          </Card>
        </div>
      </div>
    </>
  );
}
