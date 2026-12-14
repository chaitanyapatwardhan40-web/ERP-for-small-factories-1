import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { fmtQty, round4 } from "@/lib/money";
import { uuidOr404 } from "@/lib/ids";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Stepper } from "@/components/go/controls";
import { Flash, GoCard, GoPage, GoRow, Label, bigInput, bigSelect } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goFinishJobAction, goIssueAllAction } from "@/modules/frontline/actions";
import { homeLocation, jobDetail, stockLocations } from "@/modules/frontline/work";

/** A job on the floor: its steps, its materials, and finishing it into stock. */
export default async function JobPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ done?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const job = await jobDetail(db, ctx.orgId, id);
  if (!job) notFound();
  const { wo } = job;
  const open = ["released", "in_progress"].includes(wo.status);
  const locs = await stockLocations(db, ctx.orgId);
  const home = await homeLocation(db, ctx.orgId, ctx.device.locationId);
  // Parts used at a backflush step come off the shelf when that step reports; nobody issues them here.
  const lastSeq = job.ops.length ? job.ops[job.ops.length - 1].op.seq : null;
  const flagged = new Set(job.ops.filter((o) => o.op.backflush).map((o) => o.op.seq));
  const automatic = (m: (typeof job.mats)[number]) => flagged.has(m.m.opSeq ?? lastSeq ?? -1);
  const toDo = job.mats.filter((m) => !automatic(m) && Number(m.m.qtyRequired) - Number(m.m.qtyIssued) > 1e-9);
  const stepsLeft = job.ops.filter((o) => o.op.status !== "complete");
  const remaining = Math.max(0, round4(Number(wo.qty) - Number(wo.qtyComplete)));
  const backflushed = flagged.size > 0;
  return (
    <GoPage title={wo.number} back={{ href: "/go/jobs", label: "Jobs" }}>
      <Flash message={sp.done} />
      <GoCard>
        <div className="text-lg font-semibold">
          {job.sku} · {job.itemName}
        </div>
        <div className="text-base text-ink-2">
          {fmtQty(wo.qty)} {job.uom} · {wo.status.replaceAll("_", " ")}
          {Number(wo.qtyComplete) ? ` · ${fmtQty(wo.qtyComplete)} finished` : ""}
        </div>
      </GoCard>

      <GoCard title="Steps">
        {job.ops.map((o) => (
          <GoRow
            key={o.op.id}
            href={`/go/op/${o.op.id}`}
            title={`${o.op.seq} · ${o.op.name}`}
            detail={`${o.wc ?? "No work centre"} · ${fmtQty(o.op.qtyComplete)} done${o.op.backflush ? " · parts used automatically" : ""}`}
            right={
              <span
                className={`rounded-full px-3 py-1 text-sm ${o.op.status === "complete" ? "bg-good-soft text-good" : o.op.status === "in_progress" ? "bg-brand-soft text-brand-dark" : "bg-paper text-ink-2"}`}
              >
                {o.op.status === "in_progress" ? "started" : o.op.status === "complete" ? "done" : "to do"}
              </span>
            }
          />
        ))}
        {job.running.length ? <p className="mt-2 text-sm text-ink-3">On it now: {job.running.map((r) => r.who).join(", ")}</p> : null}
      </GoCard>

      {(open || wo.status === "planned") && job.mats.length ? (
        <GoCard title="Materials">
          {job.mats.map((m) => (
            <GoRow
              key={m.m.id}
              title={m.sku}
              detail={`${fmtQty(m.m.qtyIssued)} of ${fmtQty(m.m.qtyRequired)} ${m.uom} issued${automatic(m) ? ` · used at step ${m.m.opSeq ?? lastSeq}, issued as it reports` : m.m.opSeq ? ` · step ${m.m.opSeq}` : ""}`}
            />
          ))}
          {toDo.length ? (
            <a href={`/go/kit/${wo.id}`} className="mt-3 flex h-14 items-center justify-center rounded-lg bg-brand text-lg font-medium text-white active:bg-brand-dark" data-pick-kit>
              Pick the kit
            </a>
          ) : null}
          {toDo.length && open ? (
            <ActionForm action={goIssueAllAction} className="mt-3 space-y-2" large>
              <input type="hidden" name="workOrderId" value={wo.id} />
              <Label>Take them from</Label>
              <select name="locationId" defaultValue={home ?? ""} className={bigSelect}>
                {locs.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
              </select>
              <SubmitButton size="lg" variant="secondary" className="w-full">
                Or issue everything from one place
              </SubmitButton>
              {backflushed ? <p className="text-sm text-ink-3">Parts used at a step marked to use them automatically are left out: they come off the shelf when that step reports.</p> : null}
            </ActionForm>
          ) : toDo.length ? null : (
            <p className="mt-2 text-sm text-ink-3">Nothing left to issue by hand.</p>
          )}
        </GoCard>
      ) : null}

      {open ? (
        <GoCard title="Finish the job" tone={stepsLeft.length ? "plain" : "live"}>
          {stepsLeft.length ? <p className="mb-3 text-sm text-ink-3">Steps still open: {stepsLeft.map((o) => o.op.name).join(", ")}.</p> : null}
          <ActionForm action={goFinishJobAction} className="space-y-3" large>
            <input type="hidden" name="workOrderId" value={wo.id} />
            <div>
              <Label>Good, into stock</Label>
              <Stepper name="qtyGood" label="good" defaultValue={remaining} />
            </div>
            <div>
              <Label>Scrap</Label>
              <Stepper name="qtyScrap" label="scrap" defaultValue={0} />
            </div>
            <input name="scrapReason" className={bigInput} placeholder="Scrap reason, if any" />
            <div>
              <Label>Put them in</Label>
              <select name="locationId" defaultValue={job.defaultLocationId ?? home ?? ""} className={bigSelect}>
                {locs.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
              </select>
            </div>
            <SubmitButton size="lg" className="w-full">
              Finish {wo.number}
            </SubmitButton>
          </ActionForm>
        </GoCard>
      ) : null}
    </GoPage>
  );
}
