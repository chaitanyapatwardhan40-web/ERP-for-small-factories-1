import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { fmtDate, fmtMoney, fmtQty, today } from "@/lib/money";
import { balanceOfSubtype } from "@/modules/books/service";
import { orgModes } from "@/modules/platform/service";
import { PART_LABEL, unbilledByProject, unbilledLedgerForProject, wipByJob, wipLedgerForJob } from "@/modules/reports/wip";
import { Card, PageHeader, Stat, StatusBadge, Tabs } from "@/components/ui/page";
import { BOOKS_TABS } from "../tabs";

export const metadata = { title: "Work in process and unbilled work" };

const money = (n: number) => (Math.abs(n) < 0.005 ? "" : fmtMoney(n));

/**
 * What is sitting in jobs on the floor and in work not billed yet. Jobs come
 * from the Work in Process account line by line, so they add up to it; open
 * one to see its own ledger. Projects come from the hours and expenses
 * waiting to be invoiced.
 */
export default async function WipPage({ searchParams }: { searchParams: Promise<{ job?: string; project?: string; all?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const modes = await orgModes(db, ctx.orgId);
  const jobId = isUuid(sp.job) ? sp.job : null;
  const projectId = isUuid(sp.project) ? sp.project : null;
  const [wip, gl, unbilled, jobLedger, projectLedger] = await Promise.all([
    modes.make ? wipByJob(db, ctx.orgId, { all: sp.all === "1" }) : Promise.resolve(null),
    modes.make ? balanceOfSubtype(db, ctx.orgId, "wip", today()) : Promise.resolve(0),
    modes.serve ? unbilledByProject(db, ctx.orgId) : Promise.resolve([]),
    jobId ? wipLedgerForJob(db, ctx.orgId, jobId) : Promise.resolve(null),
    projectId ? unbilledLedgerForProject(db, ctx.orgId, projectId) : Promise.resolve(null),
  ]);
  const openJob = jobId && wip ? (wip.jobs.find((j) => j.woId === jobId) ?? null) : null;
  const tied = wip ? Math.abs(wip.total - gl) < 0.005 : true;
  const toBill = unbilled.reduce((s, p) => s + p.bill, 0);
  const atCost = unbilled.reduce((s, p) => s + p.cost, 0);
  const title = modes.make && modes.serve ? "Work in process and unbilled work" : modes.serve ? "Unbilled work" : "Work in process";
  return (
    <>
      <PageHeader title={title} description="By job and by project, as of today." />
      <Tabs tabs={BOOKS_TABS} current="/books/wip" />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {wip ? (
          <>
            <Stat label="Work in Process account" value={fmtMoney(gl)} tone={tied ? "good" : "bad"} hint={tied ? "the jobs below add up to it" : `jobs add up to ${fmtMoney(wip.total)}`} />
            <Stat label="In open jobs" value={fmtMoney(wip.jobsTotal)} hint={`${wip.jobs.length} job${wip.jobs.length === 1 ? "" : "s"} holding value`} />
            <Stat label="Not tied to a job" value={fmtMoney(wip.notTied)} tone={Math.abs(wip.notTied) < 0.005 ? undefined : "warn"} hint="journals posted to the account by hand" />
          </>
        ) : null}
        {modes.serve ? <Stat label="Unbilled work" value={fmtMoney(toBill)} hint={`${fmtMoney(atCost)} at cost, ${unbilled.length} project${unbilled.length === 1 ? "" : "s"}`} /> : null}
      </div>

      {jobLedger ? (
        <Card
          title={`${openJob?.number ?? "Job"} in the Work in Process account`}
          padded={false}
          className="mb-4"
          actions={
            <Link href={`/work-orders/${jobId}`} className="text-xs text-brand hover:underline">
              Open the work order
            </Link>
          }
        >
          <table className="data">
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th>What</th>
                <th>Memo</th>
                <th className="num">In</th>
                <th className="num">Out</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {jobLedger.map((l) => (
                <tr key={l.id}>
                  <td>{fmtDate(l.date)}</td>
                  <td>
                    <Link href={`/books/${l.entryId}`} className="font-mono text-xs text-brand hover:underline">
                      {l.number}
                    </Link>
                  </td>
                  <td>{PART_LABEL[l.part]}</td>
                  <td className="text-xs text-ink-2">{l.memo}</td>
                  <td className="num">{l.amount > 0 ? fmtMoney(l.amount) : ""}</td>
                  <td className="num">{l.amount < 0 ? fmtMoney(-l.amount) : ""}</td>
                  <td className="num">{fmtMoney(l.balance)}</td>
                </tr>
              ))}
              {!jobLedger.length ? (
                <tr>
                  <td colSpan={7} className="text-ink-3">
                    Nothing posted for this job yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
      ) : null}

      {projectLedger ? (
        <Card
          title={`${projectLedger.project.number} · not billed yet`}
          padded={false}
          className="mb-4"
          actions={
            <Link href={`/projects/${projectLedger.project.id}`} className="text-xs text-brand hover:underline">
              Open the project
            </Link>
          }
        >
          <table className="data">
            <thead>
              <tr>
                <th>Date</th>
                <th>What</th>
                <th className="num">Cost</th>
                <th className="num">Bills at</th>
              </tr>
            </thead>
            <tbody>
              {projectLedger.rows.map((r) => (
                <tr key={r.id}>
                  <td>{fmtDate(r.date)}</td>
                  <td>
                    {r.kind === "expense" ? "Expense: " : ""}
                    {r.what}
                  </td>
                  <td className="num">{fmtMoney(r.cost)}</td>
                  <td className="num">{projectLedger.project.billing === "fixed" ? "fixed price" : fmtMoney(r.bill)}</td>
                </tr>
              ))}
              {!projectLedger.rows.length ? (
                <tr>
                  <td colSpan={4} className="text-ink-3">
                    Everything billable on this project is billed.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
      ) : null}

      {wip ? (
        <Card
          title="Jobs"
          padded={false}
          className="mb-4"
          actions={
            <Link href={sp.all === "1" ? "/books/wip" : "/books/wip?all=1"} className="text-xs text-brand hover:underline">
              {sp.all === "1" ? "Only jobs holding value" : "Every job, finished ones too"}
            </Link>
          }
        >
          <table className="data">
            <thead>
              <tr>
                <th>Job</th>
                <th>Making</th>
                <th>Status</th>
                <th className="num">Material</th>
                <th className="num">Labour</th>
                <th className="num">Outside</th>
                <th className="num">Overhead</th>
                <th className="num">To stock</th>
                <th className="num">Scrap</th>
                <th className="num">In WIP</th>
              </tr>
            </thead>
            <tbody>
              {wip.jobs.map((j) => (
                <tr key={j.woId} className={j.woId === jobId ? "bg-brand-soft" : ""}>
                  <td>
                    <Link href={`/books/wip?job=${j.woId}${sp.all === "1" ? "&all=1" : ""}`} className="font-medium text-brand hover:underline">
                      {j.number}
                    </Link>
                  </td>
                  <td>
                    {j.sku}{" "}
                    <span className="text-ink-3">
                      {fmtQty(j.qtyComplete)} of {fmtQty(j.qty)}
                    </span>
                  </td>
                  <td>
                    <StatusBadge status={j.status} />
                  </td>
                  <td className="num">{money(j.parts.material)}</td>
                  <td className="num">{money(j.parts.labor)}</td>
                  <td className="num">{money(j.parts.outside)}</td>
                  <td className="num">{money(j.parts.overhead)}</td>
                  <td className="num">{money(j.parts.finished)}</td>
                  <td className="num">{money(j.parts.scrap)}</td>
                  <td className="num font-medium">{fmtMoney(j.balance)}</td>
                </tr>
              ))}
              {!wip.jobs.length ? (
                <tr>
                  <td colSpan={10} className="text-ink-3">
                    No job is holding value. Material issued and labour clocked show here until the job is finished.
                  </td>
                </tr>
              ) : null}
            </tbody>
            {wip.jobs.length ? (
              <tfoot>
                <tr>
                  <td colSpan={9} className="text-right text-ink-2">
                    Jobs{Math.abs(wip.notTied) >= 0.005 ? ` (plus ${fmtMoney(wip.notTied)} not tied to a job)` : ""}
                  </td>
                  <td className="num font-semibold">{fmtMoney(wip.jobsTotal)}</td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </Card>
      ) : null}

      {modes.serve ? (
        <Card title="Projects: work not billed yet" padded={false}>
          <table className="data">
            <thead>
              <tr>
                <th>Project</th>
                <th>Customer</th>
                <th className="num">Hours</th>
                <th className="num">Time at cost</th>
                <th className="num">Time to bill</th>
                <th className="num">Expenses</th>
                <th className="num">Expenses to bill</th>
                <th className="num">To bill</th>
                <th>Oldest</th>
              </tr>
            </thead>
            <tbody>
              {unbilled.map((p) => (
                <tr key={p.projectId} className={p.projectId === projectId ? "bg-brand-soft" : ""}>
                  <td>
                    <Link href={`/books/wip?project=${p.projectId}`} className="font-medium text-brand hover:underline">
                      {p.number}
                    </Link>{" "}
                    <span className="text-ink-3">{p.name}</span>
                  </td>
                  <td>{p.customer}</td>
                  <td className="num">{fmtQty(p.hours)}</td>
                  <td className="num">{money(p.timeCost)}</td>
                  <td className="num">{p.billing === "fixed" ? <span className="text-ink-3">fixed price</span> : money(p.timeBill)}</td>
                  <td className="num">{money(p.expenseCost)}</td>
                  <td className="num">{p.billing === "fixed" ? "" : money(p.expenseBill)}</td>
                  <td className="num font-medium">{fmtMoney(p.bill)}</td>
                  <td>{p.oldest ? fmtDate(p.oldest) : ""}</td>
                </tr>
              ))}
              {!unbilled.length ? (
                <tr>
                  <td colSpan={9} className="text-ink-3">
                    Every billable hour and expense is on an invoice.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
      ) : null}
      {!modes.make && !modes.serve ? <p className="text-sm text-ink-3">This company does not run jobs or projects, so nothing sits in work in process.</p> : null}
    </>
  );
}
