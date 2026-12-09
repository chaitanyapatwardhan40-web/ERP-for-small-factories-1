import Link from "@/components/ui/link";
import { Card, PageHeader } from "@/components/ui/page";
import { requireOrg } from "@/lib/tenancy";
import { helpFor } from "@/content/help";
import { getDb } from "@/lib/db";
import { orgProfile } from "@/modules/platform/service";
import { pathFor } from "@/content/walkthrough";
import { guideFor } from "@/content/business";
import { SUPPORT, PRICING, fmtPrice } from "@/lib/pricing";
import { HelpSearch } from "@/components/help-search";
import { EDITIONS, editionPrice } from "@/lib/editions";

export const metadata = { title: "Help" };

export default async function HelpPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  const ctx = await requireOrg();
  const org = await orgProfile(await getDb(), ctx.orgId);
  const path = pathFor(org.businessType);
  const guide = guideFor(path.type);
  return (
    <>
      <PageHeader title="Help" description="How to do things, the walkthrough, and a person to write to." />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <HelpSearch entries={helpFor(org.modes, org.businessType)} initial={q ?? ""} />
        </div>
        <div className="space-y-4">
          <Card title="Support">
            <p className="text-sm text-ink-2">{SUPPORT.promise}</p>
            <a href={`mailto:${SUPPORT.email}`} className="mt-2 inline-block text-sm text-brand hover:underline">
              {SUPPORT.email}
            </a>
            <p className="mt-2 text-xs text-ink-3">Say what you were doing and which document; the number on screen is enough.</p>
          </Card>
          <Card title={`Learn it in ${path.minutes} minutes`}>
            <p className="text-sm text-ink-2">The Walkthrough runs one full cycle for a {guide.short.toLowerCase()} business on the sample company {path.sample}, with what to click and what changed.</p>
            <Link href="/walkthrough" className="mt-2 inline-block text-sm text-brand hover:underline">
              Open the walkthrough →
            </Link>
          </Card>
          <Card title="Your kind of business">
            <p className="text-sm text-ink-2">
              This company is set up as: {guide.short.toLowerCase()}. The menu shows only the parts that fit; switch others on under Settings, What you use.
            </p>
            <div className="mt-2 flex flex-wrap gap-3 text-sm">
              <Link href={`/for/${guide.slug}`} className="text-brand hover:underline">
                How it is used →
              </Link>
              <Link href="/for" className="text-brand hover:underline">
                Other kinds of business
              </Link>
            </div>
          </Card>
          <Card title="The assistant">
            <p className="text-sm text-ink-2">
              Press <kbd className="rounded border border-line bg-paper px-1">Ctrl K</kbd> anywhere and ask in plain words: what&apos;s late, stock of a part, receive this, how do I invoice a shipment.
            </p>
          </Card>
          <Card title="Plan and promises">
            <ul className="space-y-1 text-sm text-ink-2">
              <li>From {fmtPrice(Math.min(...EDITIONS.map(editionPrice)))} a month per company by version, unlimited users. {PRICING.trialDays}-day trial. Your version and the card are in Billing.</li>
              <li>Export everything any time from Settings.</li>
            </ul>
            <div className="mt-2 flex gap-3 text-sm">
              <Link href="/pricing" className="text-brand hover:underline">
                Pricing
              </Link>
              <Link href="/changelog" className="text-brand hover:underline">
                What changed
              </Link>
              <Link href="/status" className="text-brand hover:underline">
                Status
              </Link>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
