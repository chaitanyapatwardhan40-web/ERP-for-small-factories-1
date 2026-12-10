import Link from "@/components/ui/link";
import { FIND_YOURS, GUIDES } from "@/content/business";
import { SHOP_TYPES } from "@/lib/modes";
import { showsDemoLogin } from "@/lib/env";
import { PRICING } from "@/lib/pricing";
import { demoEnterAction } from "@/modules/platform/actions";

export const metadata = { title: "For job shops and contract manufacturers" };
// Whether the sample companies can be opened is decided by the server environment at request time.
export const dynamic = "force-dynamic";

export default function ForIndexPage() {
  const demo = showsDemoLogin();
  return (
    <div>
      <h1 className="text-3xl font-semibold tracking-tight">One system for shops that make to order.</h1>
      <p className="mt-3 max-w-3xl text-[15px] text-ink-2">
        Quotes, orders, jobs, purchasing, stock, quality, shipping, invoices and the books, in one place, for job shops and contract manufacturers of 5 to 50 people. Say what your shop does when you
        sign up and it starts with work centers for that kind of work.
      </p>

      <div className="mt-8 grid gap-4 md:grid-cols-2">
        {GUIDES.map((g) => (
          <section key={g.slug} className="flex flex-col rounded-md border border-line bg-white p-5 shadow-xs">
            <div className="text-xs font-medium uppercase tracking-wide text-ink-3">{g.short}</div>
            <h2 className="mt-1 text-lg font-semibold">
              <Link href={`/for/${g.slug}`} className="hover:text-brand">
                {g.title.replace("Kitwise for ", "For ")}
              </Link>
            </h2>
            <p className="mt-1 text-sm text-ink-2">{g.who}</p>
            <ol className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-2">
              {g.loop.map((l, i) => (
                <li key={l.step} className="flex items-center gap-1.5">
                  <span className="rounded border border-line bg-paper px-2 py-0.5 font-medium text-ink">{l.step}</span>
                  {i < g.loop.length - 1 ? <span aria-hidden>→</span> : null}
                </li>
              ))}
            </ol>
            <p className="mt-3 flex-1 text-sm text-ink-2">
              {g.sample ? (
                <>
                  <span className="font-medium text-ink">Sample: {g.sample.name}.</span> {g.sample.line}
                </>
              ) : (
                g.setUp
              )}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {demo && g.sample ? (
                <form action={demoEnterAction}>
                  <input type="hidden" name="type" value={g.sample.type} />
                  <button type="submit" className="rounded bg-brand px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-dark">
                    Open the sample
                  </button>
                </form>
              ) : (
                <Link href={`/register?type=${g.types[0]}`} className="rounded bg-brand px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-dark">
                  Start a {PRICING.trialDays}-day trial
                </Link>
              )}
              <Link href={`/for/${g.slug}`} className="text-sm text-brand hover:underline">
                How it is used →
              </Link>
            </div>
          </section>
        ))}
      </div>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Find yours</h2>
        <p className="mt-1 max-w-3xl text-sm text-ink-2">What to pick at sign-up. It only decides the work centers you start with; every shop gets the whole system.</p>
        <div className="mt-3 overflow-hidden rounded-md border border-line bg-white">
          <table className="data">
            <thead>
              <tr>
                <th>If you are a</th>
                <th>Pick</th>
                <th>You start with</th>
              </tr>
            </thead>
            <tbody>
              {FIND_YOURS.map((r) => (
                <tr key={r.business}>
                  <td className="font-medium">
                    <Link href={`/for/${r.guide}`} className="hover:text-brand">
                      {r.business}
                    </Link>
                  </td>
                  <td>{SHOP_TYPES.find((t) => t.id === r.pick)?.label}</td>
                  <td className="text-ink-2">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-8 max-w-3xl text-sm text-ink-2">
        <h2 className="text-lg font-semibold text-ink">What every shop gets</h2>
        <p className="mt-1">
          Leads and quotes, customers with terms and price lists, purchase orders and vendor bills, invoices and payments, the ledger with profit and loss, balance sheet, aging and sales tax, import from
          a spreadsheet, export of everything, roles for each person, and an assistant that answers questions and does routine steps when asked. One{" "}
          <Link href="/pricing" className="text-brand hover:underline">
            price
          </Link>
          , everyone in the company included.
        </p>
      </section>
    </div>
  );
}
