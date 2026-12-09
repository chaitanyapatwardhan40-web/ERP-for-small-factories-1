import Link from "@/components/ui/link";
import { PRICING, SUPPORT, fmtPrice } from "@/lib/pricing";
import { EDITIONS, EDITION_INFO, editionPrice } from "@/lib/editions";

export const metadata = { title: "Pricing" };

export default function PricingPage() {
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_360px]">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Pay for what you do. Everyone in. Nothing extra.</h1>
        <p className="mt-3 max-w-2xl text-[15px] text-ink-2">
          Kitwise is the whole system for a small business that sells products or services, buys from vendors and keeps its own books: quotes, orders, purchasing, inventory,
          jobs, shipping, invoices, payments and the ledger, in one place, with the books posting themselves.
        </p>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">The versions</h2>
          <p className="mt-1 text-sm text-ink-2">Each version is the whole system for one kind of business. Move to a bigger one any time; the difference is settled on the next invoice.</p>
          <table className="data mt-3">
            <thead>
              <tr>
                <th>Version</th>
                <th>For</th>
                <th className="num">A month</th>
              </tr>
            </thead>
            <tbody>
              {EDITIONS.map((e) => (
                <tr key={e}>
                  <td className="font-medium">{EDITION_INFO[e].label}</td>
                  <td>
                    {EDITION_INFO[e].who}
                    <div className="text-xs text-ink-3">{EDITION_INFO[e].includes}.</div>
                  </td>
                  <td className="num">{fmtPrice(editionPrice(e))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">What every version includes</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {PRICING.includes.map((line) => (
              <li key={line} className="flex gap-2">
                <span className="mt-[3px] inline-block h-4 w-4 shrink-0 rounded-full bg-brand-soft text-center text-[11px] leading-4 text-brand">✓</span>
                <span>{line}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">Never extra</h2>
          <p className="mt-1 text-sm text-ink-2">The things other systems charge for after you have signed. Not here, not later.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {PRICING.neverExtra.map((line) => (
              <span key={line} className="rounded-full border border-line bg-white px-3 py-1 text-sm">
                {line}
              </span>
            ))}
          </div>
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">The data promise</h2>
          <ul className="mt-3 space-y-2 text-sm text-ink-2">
            {PRICING.dataPromise.map((line) => (
              <li key={line} className="flex gap-2">
                <span className="mt-[7px] inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-ink-3" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">Support</h2>
          <p className="mt-1 text-sm text-ink-2">
            {SUPPORT.promise} Write to <a href={`mailto:${SUPPORT.email}`} className="text-brand hover:underline">{SUPPORT.email}</a>. Help is also built into the app, with
            a walkthrough of one job from quote to cash.
          </p>
        </section>

        <section className="mt-8 rounded-md border border-brand/20 bg-brand-soft px-4 py-3 text-sm text-brand-dark">{PRICING.guarantee}</section>
      </div>

      <aside className="h-fit rounded-md border border-line bg-white p-6 shadow-xs lg:sticky lg:top-6">
        <div className="text-xs font-medium uppercase tracking-wide text-ink-3">Per company, per month, from</div>
        <div className="mt-2 flex items-baseline gap-1">
          <span className="text-5xl font-semibold tabular-nums tracking-tight">{fmtPrice(Math.min(...EDITIONS.map(editionPrice)))}</span>
          <span className="text-sm text-ink-3">/ month</span>
        </div>
        <ul className="mt-4 space-y-1.5 text-sm text-ink-2">
          <li>Unlimited users</li>
          <li>Every feature of your version</li>
          <li>Month to month, cancel any time</li>
          <li>{PRICING.trialDays}-day free trial, no card to start</li>
          <li>Migration included</li>
        </ul>
        <Link href="/register" className="mt-5 block rounded bg-brand px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-brand-dark">
          Start a {PRICING.trialDays}-day trial
        </Link>
        <p className="mt-3 text-center text-xs text-ink-3">
          Want to see it first?{" "}
          <Link href="/login" className="text-brand hover:underline">
            Open the demo
          </Link>
        </p>
      </aside>
    </div>
  );
}
