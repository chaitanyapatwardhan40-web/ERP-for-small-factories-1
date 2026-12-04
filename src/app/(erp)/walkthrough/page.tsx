import Link from "@/components/ui/link";
import { Card, PageHeader } from "@/components/ui/page";
import { requireOrg } from "@/lib/tenancy";
import { isDemo } from "@/lib/env";
import { STEPS } from "@/content/walkthrough";

export const metadata = { title: "Walkthrough" };

export default async function WalkthroughPage() {
  await requireOrg();
  const demo = isDemo();
  return (
    <>
      <PageHeader
        title="Quote to cash, start to finish"
        description="One job through the whole system. Read a step, click through to the screen, come back for the next."
      />
      {demo ? (
        <p className="mb-5 max-w-3xl text-sm text-ink-2">
          This workspace is the sample company, Northline Kitting &amp; Assembly, so the customer, prices, kit and vendors below already exist. Everything you do here is kept for a while and then reset, so
          nothing can go wrong.
        </p>
      ) : null}
      <ol className="max-w-3xl space-y-4">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <Card
              title={
                <span className="flex items-center gap-2">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand text-[11px] font-semibold text-white">{i + 1}</span>
                  {s.title}
                </span>
              }
              actions={
                <Link href={s.where.href} className="text-sm text-brand hover:underline">
                  {s.where.label} →
                </Link>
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
            </Card>
          </li>
        ))}
      </ol>
      <p className="mt-6 max-w-3xl text-sm text-ink-3">
        Done? Drafts you no longer want can be deleted from their own page (quotes, orders, work orders and purchase orders with nothing received, shipped or billed). Anything further along is
        cancelled or closed so the paper trail stays.
      </p>
    </>
  );
}
