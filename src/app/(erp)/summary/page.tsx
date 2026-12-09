import { redirect } from "next/navigation";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { today } from "@/lib/money";
import { Card, PageHeader } from "@/components/ui/page";
import { Button } from "@/components/ui/button";
import { SavedViews } from "@/components/saved-views";
import { SummaryChart, SummaryTable, SummaryWorking } from "@/components/charts/summary-chart";
import { figure } from "@/lib/figures";
import { summarize } from "@/modules/reports/summary";
import { ALLOWED, BY_WORDS, MEASURES, MEASURE_WORDS, PERIODS, PERIOD_WORDS, specHref, specOf, type By, type Measure } from "@/modules/reports/summary-spec";
import { askNumbers } from "@/modules/assistant/service";

export const metadata = { title: "Number questions" };

/**
 * One number, broken down: chosen here, or asked in words ("sales by customer
 * this quarter"). It can be saved as a view, pinned to Today and emailed.
 */
export default async function SummaryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const asOf = today();
  let problem: string | null = null;
  if (sp.q) {
    const parsed = await askNumbers(sp.q, asOf);
    if (parsed && !("problem" in parsed)) redirect(specHref(parsed));
    problem = parsed ? parsed.problem : `"${sp.q}" is not a question this page understands. Try "sales by customer this quarter" or "purchases by vendor last year".`;
  }
  const measure = (MEASURES as readonly string[]).includes(sp.measure ?? "") ? (sp.measure as Measure) : "sales";
  const by = ALLOWED[measure].includes(sp.by as By) ? (sp.by as By) : ALLOWED[measure][0];
  if (sp.by && by !== sp.by) problem = `${MEASURE_WORDS[measure]} can be broken down by ${ALLOWED[measure].map((b) => BY_WORDS[b]).join(", ").replace(/, ([^,]+)$/, " or $1")}; here by ${BY_WORDS[by]}.`;
  const spec = specOf({ measure, by, period: sp.period ?? "this_year" }) ?? { measure, by, period: "this_year" };
  const s = await summarize(db, ctx.orgId, spec, asOf);
  const time = by === "month" || by === "week";
  return (
    <>
      <PageHeader title="Number questions" description="One number, broken down, with how it was worked out." />
      <form action="/summary" className="no-print mb-3 flex flex-wrap items-center gap-2 text-sm">
        <input name="q" defaultValue={sp.q ?? ""} placeholder="Ask: sales by customer this quarter" className="h-9 w-80 rounded border border-line bg-white px-3" aria-label="Ask a number question" />
        <Button type="submit" variant="secondary">
          Ask
        </Button>
      </form>
      <form action="/summary" className="no-print mb-4 flex flex-wrap items-center gap-2 text-sm">
        <select name="measure" defaultValue={measure} className="h-9 rounded border border-line bg-white px-2" aria-label="What">
          {MEASURES.map((m) => (
            <option key={m} value={m}>
              {MEASURE_WORDS[m]}
            </option>
          ))}
        </select>
        <span className="text-ink-3">by</span>
        <select name="by" defaultValue={by} className="h-9 rounded border border-line bg-white px-2" aria-label="By">
          {[...new Set(Object.values(ALLOWED).flat())].map((b) => (
            <option key={b} value={b}>
              {BY_WORDS[b]}
            </option>
          ))}
        </select>
        <select name="period" defaultValue={(PERIODS as readonly string[]).includes(spec.period) ? spec.period : ""} className="h-9 rounded border border-line bg-white px-2" aria-label="When">
          {(PERIODS as readonly string[]).includes(spec.period) ? null : <option value={spec.period}>{s.title.split(", ").slice(-1)[0]}</option>}
          {PERIODS.map((p) => (
            <option key={p} value={p}>
              {PERIOD_WORDS[p]}
            </option>
          ))}
        </select>
        <Button type="submit">Show</Button>
      </form>
      {problem ? <div className="mb-4 rounded border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn">{problem}</div> : null}
      <SavedViews kind="summary" params={{ measure: spec.measure, by: spec.by, period: spec.period, view: sp.view }} current={sp.view} />
      <Card title={s.title} actions={<span className="text-sm font-medium tabular-nums">{figure(s.total, s.unit)}</span>}>
        <div className="space-y-4">
          <SummaryChart summary={s} />
          {time ? <SummaryTable summary={s} /> : null}
          <SummaryWorking summary={s} />
        </div>
      </Card>
    </>
  );
}
