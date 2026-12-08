import { notFound } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { employees, items, laborEntries, workCenters, workOrderMaterials, workOrderOperations, workOrders } from "@/lib/db/schema";
import { fmtQty, round4 } from "@/lib/money";
import { uuidOr404 } from "@/lib/ids";
import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Elapsed, Stepper } from "@/components/go/controls";
import { GoCard, GoPage, Label, bigInput } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goStartAction, goStopAction } from "@/modules/frontline/actions";
import { runningJob } from "@/modules/frontline/work";

/** One step of a job: start it, pause it, or say it is done with how many were good. */
export default async function OperationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const [row] = await db
    .select({ op: workOrderOperations, wo: workOrders, sku: items.sku, itemName: items.name, uom: items.uom, wc: workCenters.name })
    .from(workOrderOperations)
    .innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId))
    .innerJoin(items, eq(items.id, workOrders.itemId))
    .leftJoin(workCenters, eq(workCenters.id, workOrderOperations.workCenterId))
    .where(and(eq(workOrderOperations.id, id), eq(workOrderOperations.orgId, ctx.orgId)));
  if (!row) notFound();
  const { op, wo } = row;
  const [mine, others, mats] = await Promise.all([
    runningJob(db, ctx.orgId, ctx.employee.id),
    db
      .select({ name: employees.name })
      .from(laborEntries)
      .innerJoin(employees, eq(employees.id, laborEntries.employeeId))
      .where(and(eq(laborEntries.workOrderOperationId, op.id), isNull(laborEntries.endedAt))),
    db.select({ m: workOrderMaterials, sku: items.sku }).from(workOrderMaterials).innerJoin(items, eq(items.id, workOrderMaterials.itemId)).where(eq(workOrderMaterials.workOrderId, wo.id)),
  ]);
  const onThis = mine?.op.id === op.id ? mine : null;
  const elsewhere = mine && !onThis ? mine : null;
  const remaining = Math.max(0, round4(Number(wo.qty) - Number(op.qtyComplete)));
  const open = ["released", "in_progress"].includes(wo.status) && op.status !== "complete";
  const lastSeq = (await db.select({ seq: workOrderOperations.seq }).from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id))).reduce((m, o) => Math.max(m, o.seq), 0);
  const usedHere = mats.filter((m) => (m.m.opSeq ?? lastSeq) === op.seq);
  return (
    <GoPage title={`${wo.number} · ${op.name}`} back={{ href: `/go/wo/${wo.id}`, label: wo.number }}>
      <GoCard>
        <div className="text-lg font-semibold">
          {row.sku} · {row.itemName}
        </div>
        <div className="text-base text-ink-2">
          Step {op.seq}
          {row.wc ? ` · ${row.wc}` : ""} · {fmtQty(op.qtyComplete)} of {fmtQty(wo.qty)} done{Number(op.qtyScrap) ? `, ${fmtQty(op.qtyScrap)} scrap` : ""}
        </div>
        {op.instructions ? <p className="mt-2 rounded border border-line bg-paper px-3 py-2 text-base">{op.instructions}</p> : null}
        {op.backflush && usedHere.length ? (
          <p className="mt-2 text-sm text-ink-3">The parts for this step ({usedHere.map((m) => m.sku).join(", ")}) come off the shelf when you report what you made.</p>
        ) : null}
        {others.length && !onThis ? <p className="mt-2 text-sm text-ink-3">On it now: {others.map((o) => o.name).join(", ")}</p> : null}
      </GoCard>

      {onThis ? (
        <GoCard tone="live" title="You are on this">
          <div className="mb-3 text-3xl">
            <Elapsed since={onThis.entry.startedAt.toISOString()} />
          </div>
          <ActionForm action={goStopAction} className="space-y-3" large>
            <input type="hidden" name="laborEntryId" value={onThis.entry.id} />
            <input type="hidden" name="mode" value="done" />
            <div>
              <Label>Good</Label>
              <Stepper name="qtyGood" label="good" defaultValue={remaining} />
            </div>
            <div>
              <Label>Scrap</Label>
              <Stepper name="qtyScrap" label="scrap" defaultValue={0} />
            </div>
            <input name="scrapReason" className={bigInput} placeholder="Scrap reason, if any" />
            <label className="flex min-h-14 items-center gap-3 rounded-lg border border-line bg-white px-4 text-lg">
              <input type="checkbox" name="finished" defaultChecked className="h-6 w-6" /> This step is finished
            </label>
            <SubmitButton size="lg" className="w-full">
              Done
            </SubmitButton>
          </ActionForm>
          <ActionForm action={goStopAction} className="mt-3" large>
            <input type="hidden" name="laborEntryId" value={onThis.entry.id} />
            <input type="hidden" name="mode" value="pause" />
            <SubmitButton size="lg" variant="secondary" className="w-full">
              Pause (keep the hours, nothing finished)
            </SubmitButton>
          </ActionForm>
        </GoCard>
      ) : open ? (
        elsewhere ? (
          <GoCard tone="warn">
            <p className="text-base">
              You are on{" "}
              <Link href={`/go/op/${elsewhere.op.id}`} className="font-medium underline">
                {elsewhere.wo.number} · {elsewhere.op.name}
              </Link>
              . Pause or finish that first.
            </p>
          </GoCard>
        ) : (
          <form action={goStartAction}>
            <input type="hidden" name="operationId" value={op.id} />
            <button className="h-16 w-full rounded-lg bg-brand text-xl font-semibold text-white active:bg-brand-dark">Start</button>
          </form>
        )
      ) : (
        <GoCard>
          <p className="text-base text-ink-2">{op.status === "complete" ? "This step is done." : `${wo.number} is ${wo.status.replaceAll("_", " ")}.`}</p>
        </GoCard>
      )}
    </GoPage>
  );
}
