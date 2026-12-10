import { notFound, redirect } from "next/navigation";
import Link from "@/components/ui/link";
import { GUIDES } from "@/content/business";
import { pathFor } from "@/content/walkthrough";
import { showsDemoLogin } from "@/lib/env";
import { PRICING, fmtPrice } from "@/lib/pricing";
import { demoEnterAction } from "@/modules/platform/actions";

// Whether the sample company can be opened is decided by the server environment at request time.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const g = GUIDES.find((x) => x.slug === slug);
  return { title: g ? g.title : "For your shop" };
}

/** Guides that used to be here: the kinds of business Kitwise no longer sells to, and the old name of the shops' guide. */
const MOVED: Record<string, string> = { manufacturing: "/for/contract-manufacturing", trading: "/for", services: "/for", cafe: "/for" };

export default async function ForBusinessPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (MOVED[slug]) redirect(MOVED[slug]);
  const g = GUIDES.find((x) => x.slug === slug);
  if (!g) notFound();
  const demo = showsDemoLogin();
  // Every kind of shop follows the manufacturing walkthrough, on the sample shop.
  const path = pathFor("manufacturer");
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_340px]">
      <div>
        <nav className="mb-4 flex flex-wrap gap-1" aria-label="Kinds of shop">
          {GUIDES.map((x) => (
            <Link key={x.slug} href={`/for/${x.slug}`} className={`rounded-full border px-3 py-1 text-xs ${x.slug === g.slug ? "border-brand bg-brand-soft text-brand-dark" : "border-line bg-white text-ink-2 hover:text-ink"}`}>
              {x.short}
            </Link>
          ))}
          <Link href="/for" className="rounded-full px-3 py-1 text-xs text-ink-3 hover:text-ink">
            Both
          </Link>
        </nav>
        <h1 className="text-3xl font-semibold tracking-tight">{g.title}</h1>
        <p className="mt-2 text-sm text-ink-3">{g.who}</p>
        <p className="mt-3 max-w-2xl text-[15px] text-ink-2">{g.pitch}</p>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">The loop you run</h2>
          <ol className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {g.loop.map((l, i) => (
              <li key={l.step} className="rounded-md border border-line bg-white px-3 py-2.5">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand text-[11px] font-semibold text-white">{i + 1}</span>
                  {l.step}
                </div>
                <p className="mt-1 text-xs text-ink-2">{l.detail}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">The screens you will live in</h2>
          <dl className="mt-3 divide-y divide-line rounded-md border border-line bg-white">
            {g.screens.map((s) => (
              <div key={s.href} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[180px_1fr]">
                <dt className="font-medium">{s.label}</dt>
                <dd className="text-ink-2">{s.what}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-sm text-ink-3">{g.setUp}</p>
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">Your first hour</h2>
          <ol className="mt-3 list-inside list-decimal space-y-1 text-sm text-ink-2">
            {g.firstHour.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">The full cycle, step by step</h2>
          <p className="mt-1 text-sm text-ink-2">
            The walkthrough inside the app takes about {path.minutes} minutes on the sample shop, {path.sample}. These are its steps.
          </p>
          <ol className="mt-3 space-y-2">
            {path.steps.map((s, i) => (
              <li key={s.title} className="rounded-md border border-line bg-white px-3 py-2.5">
                <div className="text-sm font-medium">
                  {i + 1}. {s.title} <span className="font-normal text-ink-3">· {s.where.label}</span>
                </div>
                <ul className="mt-1 list-inside list-disc space-y-0.5 text-sm text-ink-2">
                  {s.doing.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">Where it stops today</h2>
          <p className="mt-1 text-sm text-ink-2">Better to read it here than to find out after you have moved in.</p>
          <ul className="mt-3 space-y-2 text-sm text-ink-2">
            {g.notYet.map((line) => (
              <li key={line} className="flex gap-2">
                <span className="mt-[7px] inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-ink-3" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <aside className="h-fit rounded-md border border-line bg-white p-5 shadow-xs lg:sticky lg:top-6">
        {g.sample ? (
          <>
            <div className="text-xs font-medium uppercase tracking-wide text-ink-3">The sample shop</div>
            <div className="mt-1 text-lg font-semibold">{g.sample.name}</div>
            <p className="mt-1 text-sm text-ink-2">{g.sample.line}</p>
            <div className="mt-3 text-xs font-medium uppercase tracking-wide text-ink-3">Things to look at</div>
            <ul className="mt-1 list-inside list-disc space-y-1 text-sm text-ink-2">
              {g.sample.look.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <div className="text-xs font-medium uppercase tracking-wide text-ink-3">Try it on your own parts</div>
            <p className="mt-1 text-sm text-ink-2">{g.setUp}</p>
          </>
        )}
        {demo && g.sample ? (
          <form action={demoEnterAction} className="mt-5">
            <input type="hidden" name="type" value={g.sample.type} />
            <button type="submit" className="block w-full rounded bg-brand px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-brand-dark">
              Open {g.sample.name}
            </button>
            <p className="mt-2 text-center text-xs text-ink-3">No sign-up. You go in as the owner; changes reset.</p>
          </form>
        ) : (
          <>
            <Link href={`/register?type=${g.types[0]}`} className="mt-5 block rounded bg-brand px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-brand-dark">
              Start a {PRICING.trialDays}-day trial
            </Link>
            <p className="mt-2 text-center text-xs text-ink-3">
              Then {fmtPrice()} a month, everyone in the shop included.{" "}
              <Link href="/pricing" className="text-brand hover:underline">
                Pricing
              </Link>
            </p>
          </>
        )}
      </aside>
    </div>
  );
}
