import Link from "@/components/ui/link";
import { Card, PageHeader } from "@/components/ui/page";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { orgProfile } from "@/modules/platform/service";
import { hiddenByModes } from "@/lib/nav";
import { PATHS, pathFor } from "@/content/walkthrough";
import { audience, guideFor, isPublicGuide } from "@/content/business";
import { sharedSamples } from "@/lib/env";

export const metadata = { title: "Walkthrough" };

export default async function WalkthroughPage({ searchParams }: { searchParams: Promise<{ path?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const org = await orgProfile(db, ctx.orgId);
  const mine = pathFor(org.businessType);
  // Every shop follows the one shop path; a company set up before as a trader or a service firm also has its own.
  const shown = PATHS.filter((p) => p.id === "make" || p.id === mine.id);
  const path = shown.find((p) => p.id === sp.path) ?? mine;
  const other = path.id !== mine.id;
  // The steps name real records only in that path's own sample company.
  const onSample = org.sample && org.name === path.sample;
  const guide = other ? guideFor(path.type) : guideFor(org.businessType);
  return (
    <>
      <PageHeader title={path.title} description={path.description} />
      {shown.length > 1 ? (
        <nav className="mb-4 flex flex-wrap gap-1" aria-label="Walkthroughs by kind of business">
          {shown.map((p) => (
            <Link
              key={p.id}
              href={p.id === mine.id ? "/walkthrough" : `/walkthrough?path=${p.id}`}
              className={`rounded-full border px-3 py-1 text-xs ${p.id === path.id ? "border-brand bg-brand-soft text-brand-dark" : "border-line bg-white text-ink-2 hover:text-ink"}`}
            >
              {p.tab}
              {p.id === mine.id ? " · yours" : ""}
            </Link>
          ))}
        </nav>
      ) : null}
      <p className="mb-5 max-w-3xl text-sm text-ink-2">
        {onSample ? (
          <>
            This workspace is the sample company {path.sample}, so the customers, prices and suppliers below already exist. About {path.minutes} minutes.{" "}
            {sharedSamples()
              ? "Everyone trying the demo uses this company, so a step may already be done today; it all goes back to how it started every night, so nothing can go wrong."
              : "Everything you do here is kept for a while and then reset, so nothing can go wrong."}
          </>
        ) : other ? (
          <>
            This is how {audience(guide)} run the cycle. The names below belong to the sample company {path.sample}
            {org.sample ? "; switch to it from the company name at the top to follow along" : ""}. Screens your company has switched off are marked.
          </>
        ) : (
          <>The names below belong to the sample company {path.sample}; use your own customers and products as you go. About {path.minutes} minutes.</>
        )}{" "}
        {isPublicGuide(guide) ? (
          <Link href={`/for/${guide.slug}`} className="text-brand hover:underline">
            How {audience(guide)} use Kitwise
          </Link>
        ) : null}
      </p>
      <ol className="max-w-3xl space-y-4">
        {path.steps.map((s, i) => {
          const off = hiddenByModes(s.where.href, org.modes);
          return (
            <li key={s.title}>
              <Card
                title={
                  <span className="flex items-center gap-2">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand text-[11px] font-semibold text-white">{i + 1}</span>
                    {s.title}
                  </span>
                }
                actions={
                  off ? (
                    <Link href="/settings#modes" className="text-xs text-ink-3 hover:text-ink" title="Switch it on under Settings, What you use">
                      {s.where.label}: switched off
                    </Link>
                  ) : (
                    <Link href={s.where.href} className="text-sm text-brand hover:underline">
                      {s.where.label} →
                    </Link>
                  )
                }
              >
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <div className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-3">Do</div>
                    <ul className="list-inside list-disc space-y-1 text-sm">
                      {s.doing.map((d) => (
                        <li key={d}>{d}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-3">What changed</div>
                    <ul className="list-inside list-disc space-y-1 text-sm text-ink-2">
                      {s.see.map((d) => (
                        <li key={d}>{d}</li>
                      ))}
                    </ul>
                    {s.ask ? (
                      <p className="mt-2 text-xs text-ink-3">
                        Or press <kbd className="rounded border border-line bg-paper px-1">Ctrl K</kbd> and type: <span className="font-mono text-ink-2">{s.ask}</span>
                      </p>
                    ) : null}
                  </div>
                </div>
                {s.phone ? (
                  <div className="mt-4 rounded border border-line bg-paper px-3 py-2">
                    <div className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-3">On a phone or tablet</div>
                    <ul className="list-inside list-disc space-y-1 text-sm">
                      {s.phone.map((d) => (
                        <li key={d}>{d}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </Card>
            </li>
          );
        })}
      </ol>
      <p className="mt-6 max-w-3xl text-sm text-ink-3">Done? {path.done}</p>
    </>
  );
}
