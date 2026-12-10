import Link from "@/components/ui/link";
import { PRICING, SUPPORT, fmtPrice } from "@/lib/pricing";

export const metadata = { title: "Pricing" };

export default function PricingPage() {
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_360px]">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">One price for the shop. Everyone in. Nothing extra.</h1>
        <p className="mt-3 max-w-2xl text-[15px] text-ink-2">
          Kitwise is the whole system for a job shop or contract manufacturer: quotes, orders, jobs, the shop floor, purchasing, stock, quality, shipping, invoices, payments and the ledger, in one
          place, with the books posting themselves.{" "}
          <Link href="/for" className="text-brand hover:underline">
            How shops use it
          </Link>
        </p>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">What it includes</h2>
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
        <div className="text-xs font-medium uppercase tracking-wide text-ink-3">Per shop, per month</div>
        <div className="mt-2 flex items-baseline gap-1">
          <span className="text-5xl font-semibold tabular-nums tracking-tight">{fmtPrice()}</span>
          <span className="text-sm text-ink-3">/ month</span>
        </div>
        <ul className="mt-4 space-y-1.5 text-sm text-ink-2">
          <li>Unlimited users, the shop floor included</li>
          <li>Every feature</li>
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
