import Link from "@/components/ui/link";
import type { ChecklistItem } from "@/lib/db/schema";
import { Card, StatusBadge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { InspectionChecklist } from "@/components/forms/inspection-checklist";
import { recordInspectionAction } from "@/modules/quality/actions";
import type { InspectionTrace } from "@/modules/trace/service";
import { fmtDateTime, fmtQty } from "@/lib/money";

export type JobPlan = { id: string; name: string; stage: "incoming" | "in_process" | "final"; sampleSize: number; checklist: ChecklistItem[] };

/** Inspections recorded against a job: the first article and the final, each with a report that prints. */
export function InspectionsCard({ woId, itemId, plans, done, open, mayInspect }: { woId: string; itemId: string; plans: JobPlan[]; done: InspectionTrace[]; open: boolean; mayInspect: boolean }) {
  return (
    <Card title="Inspections" padded={false}>
      {done.length ? (
        <table className="data" data-inspections>
          <thead>
            <tr>
              <th>Inspection</th>
              <th>When</th>
              <th>By</th>
              <th className="num">Checked</th>
              <th className="num">Rejected</th>
              <th>Result</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {done.map((i) => (
              <tr key={i.id}>
                <td className="font-medium">{i.plan}</td>
                <td className="text-xs">{fmtDateTime(i.at)}</td>
                <td>{i.by}</td>
                <td className="num">{fmtQty(i.qtyInspected)}</td>
                <td className="num">{fmtQty(i.qtyRejected)}</td>
                <td>
                  <StatusBadge status={i.result} />
                </td>
                <td>
                  <Link href={`/print/inspection/${i.id}`} className="text-brand hover:underline" data-inspection-report>
                    Report
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="p-4 text-sm text-ink-3">Nothing recorded for this job yet.</p>
      )}
      {open && mayInspect ? (
        <div className="space-y-2 border-t border-line p-3">
          {plans.map((p) => (
            <details key={p.id} className="rounded border border-line" data-plan={p.name}>
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-brand">
                Record {p.name.toLowerCase()}
                <span className="ml-2 font-normal text-ink-3">{p.checklist.length} checks</span>
              </summary>
              <ActionForm action={recordInspectionAction} className="space-y-3 border-t border-line p-3">
                <input type="hidden" name="planId" value={p.id} />
                <input type="hidden" name="stage" value={p.stage} />
                <input type="hidden" name="refType" value="wo" />
                <input type="hidden" name="refId" value={woId} />
                <input type="hidden" name="itemId" value={itemId} />
                <input type="hidden" name="returnTo" value={`/work-orders/${woId}`} />
                <div className="flex flex-wrap items-end gap-2">
                  <div className="w-28">
                    <span className="mb-1 block text-xs text-ink-2">Parts checked</span>
                    <Input name="qtyInspected" type="number" step="1" min="0" defaultValue={p.sampleSize} />
                  </div>
                  <div className="w-28">
                    <span className="mb-1 block text-xs text-ink-2">Rejected</span>
                    <Input name="qtyRejected" type="number" step="1" min="0" defaultValue={0} />
                  </div>
                  <div className="min-w-48 flex-1">
                    <span className="mb-1 block text-xs text-ink-2">Notes</span>
                    <Input name="notes" />
                  </div>
                </div>
                <InspectionChecklist checklist={p.checklist} />
                <div className="flex items-center gap-3">
                  <SubmitButton size="sm">Record result</SubmitButton>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="openNcr" defaultChecked /> Open an NCR if it fails
                  </label>
                </div>
              </ActionForm>
            </details>
          ))}
          {!plans.length ? (
            <p className="text-sm text-ink-3">
              No inspection plans yet. Add a first article or a final inspection plan under{" "}
              <Link href="/quality" className="text-brand hover:underline">
                Inspections
              </Link>
              .
            </p>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
