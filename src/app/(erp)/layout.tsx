import { Sidebar } from "@/components/layout/sidebar";
import { lookOnly, requireOrg } from "@/lib/tenancy";
import { nudgeDeliveries } from "@/modules/api/hooks";
import { getDb } from "@/lib/db";
import { isDemo, sharedSamples } from "@/lib/env";
import { eq } from "drizzle-orm";
import { orgs } from "@/lib/db/schema";
import { modesOf } from "@/lib/modes";
import { ModeNotice } from "@/components/layout/mode-notice";
import { BackButton } from "@/components/layout/back-button";
import { orgsForUser } from "@/modules/platform/service";
import { AssistantPanel } from "@/components/assistant/panel";
import { ASSISTANT_PLACEHOLDER } from "@/modules/assistant/service";
import { Suspense } from "react";
import { leavePracticeAction, logoutAction, resetPracticeAction, switchOrgAction } from "@/modules/platform/actions";
import { practiceOf } from "@/modules/platform/clone";
import { EDITION_INFO } from "@/lib/editions";
import Link from "@/components/ui/link";

export const dynamic = "force-dynamic";

export default async function ErpLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireOrg();
  const db = await getDb();
  const mine = await orgsForUser(db, ctx.userId);
  const demo = isDemo();
  const [orgRow] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId));
  const modes = modesOf(orgRow?.settings);
  const practiceSource = orgRow?.settings.practiceOf ? await practiceOf(db, ctx.orgId) : null;
  const sharedSample = sharedSamples() && !!orgRow?.settings.demoBuiltOn;
  // A company whose trial or payments stopped is read-only for everyone until a version is chosen.
  const look = ctx.locked ? "all" : lookOnly(ctx.role);
  const access = ctx.access;
  const owner = ctx.role === "owner";
  // Webhook retries that came due go out when anyone uses the app (at most once a minute per server).
  nudgeDeliveries();
  return (
    <div className="flex min-h-screen">
      <div className="no-print sticky top-0 h-screen">
        <Sidebar orgName={ctx.session.org!.name} modes={modes} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {practiceSource ? (
          <div className="no-print flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-brand/20 bg-brand/5 px-5 py-1.5 text-xs text-ink-2">
            <span>
              <span className="font-medium text-ink">Practice workspace.</span> A copy of {practiceSource.name}; nothing here touches the real company.
            </span>
            <form action={leavePracticeAction}>
              <button type="submit" className="text-brand hover:underline">
                Back to {practiceSource.name}
              </button>
            </form>
            {ctx.role === "owner" ? (
              <form action={resetPracticeAction}>
                <input type="hidden" name="id" value={ctx.orgId} />
                <button type="submit" className="text-brand hover:underline">
                  Reset to a fresh copy
                </button>
              </form>
            ) : null}
          </div>
        ) : demo || sharedSample ? (
          <div className="no-print border-b border-warn/20 bg-warn-soft px-5 py-1.5 text-xs text-warn">
            {sharedSample
              ? "Sample company, shared with everyone trying the demo. It goes back to how it started every night."
              : process.env.VERCEL
                ? "Demo without a database: a record you just made may be missing on the next page. Connect a database to try whole workflows."
                : "Demo workspace. Sample data; changes are kept for a while and then reset."}
          </div>
        ) : null}
        <header className="no-print flex h-11 items-center justify-between border-b border-line bg-white px-5">
          <div className="flex min-w-0 items-center gap-3">
            <Suspense fallback={null}>
              <BackButton />
            </Suspense>
            <div className="truncate text-[13px] text-ink-2">
              <Link href="/account/security" className="hover:text-ink hover:underline" title="Your sign-in: two-factor and where you are signed in">
                {ctx.session.user.name}
              </Link>{" "}
              <span className="capitalize text-ink-3">· {ctx.role}</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {mine.length > 1 ? (
              <form action={switchOrgAction}>
                <select name="orgId" defaultValue={ctx.orgId} className="rounded border border-line bg-white px-2 py-1 text-[13px]">
                  {mine.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
                <button className="ml-1 text-xs text-brand hover:underline" type="submit">
                  Switch
                </button>
              </form>
            ) : null}
            <form action={logoutAction}>
              <button className="text-[13px] text-ink-2 hover:text-ink" type="submit">
                Sign out
              </button>
            </form>
          </div>
        </header>
        <ModeNotice modes={modes} />
        {ctx.locked ? (
          <div className="no-print border-b border-bad/30 bg-bad-soft px-5 py-1.5 text-xs text-bad">
            Read-only. {access.why}{" "}
            {owner ? (
              <>
                <Link href="/settings/billing" className="font-medium underline">
                  Choose a version to keep working
                </Link>
                .
              </>
            ) : (
              "The owner can choose a version in Billing to keep working."
            )}{" "}
            Nothing is deleted, and Export everything stays open.
          </div>
        ) : access.state === "trial" && owner && !access.practiceOf ? (
          <div className="no-print border-b border-line bg-paper px-5 py-1.5 text-xs text-ink-2">
            Trial: {access.daysLeft} day{access.daysLeft === 1 ? "" : "s"} left on {EDITION_INFO[access.edition ?? "everything"].label}.{" "}
            <Link href="/settings/billing" className="text-brand hover:underline">
              Billing
            </Link>
          </div>
        ) : access.note && owner ? (
          <div className="no-print border-b border-warn/20 bg-warn-soft px-5 py-1.5 text-xs text-warn">
            {access.note}{" "}
            <Link href="/settings/billing" className="underline">
              Billing
            </Link>
          </div>
        ) : null}
        {look && !ctx.locked ? (
          <div className="no-print border-b border-line bg-paper px-5 py-1.5 text-xs text-ink-2">
            {look === "books"
              ? "Accountant: you can look at everything and work in the books. Orders, stock and the rest are changed by the office."
              : "Read only: you can look at everything. Changes are made by the office."}
          </div>
        ) : null}
        {/* Room at the bottom so the assistant's floating button never covers the last button on a page. */}
        <main data-look={look ?? undefined} className="flex-1 px-6 pb-20 pt-5 print:pb-5">
          {children}
        </main>
      </div>
      <Suspense fallback={null}>
        <AssistantPanel placeholder={ASSISTANT_PLACEHOLDER} />
      </Suspense>
    </div>
  );
}
