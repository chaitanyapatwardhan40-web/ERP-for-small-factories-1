import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { uuidOr404 } from "@/lib/ids";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { kitFor } from "@/modules/contract/kits";
import { pickKitAction } from "@/modules/contract/actions";
import { Badge, Card, PageHeader, StatusBadge } from "@/components/ui/page";
import { LinkButton } from "@/components/ui/button";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input } from "@/components/ui/fields";
import { fmtDate, fmtDay, fmtQty } from "@/lib/money";
import { qtyWords } from "@/lib/units";

export const metadata = { title: "Pick the kit" };

/**
 * A job's kit: each part it still needs, where the book says it is, and what
 * is not here. What was pulled is typed against the place it came from, and
 * Picked issues it to the job from that place and lot.
 */
export default async function KitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const kit = await kitFor(db, ctx.orgId, id);
  if (!kit) notFound();
  const open = ["planned", "released", "in_progress"].includes(kit.status);
  const mayPick = can(ctx.role, "inventory.edit") && open;
  const toPull = kit.lines.filter((l) => !l.automatic && l.need > 0);
  const short = toPull.filter((l) => l.short > 0);
  const kept = toPull.filter((l) => l.kept > 0);
  // Each place a part can be pulled from is one line of the form, numbered here.
  let fields = 0;
  const lines = kit.lines.map((l) => {
    const done = l.need <= 0;
    const rows: ((typeof l.places)[number] & { idx: number })[] = l.automatic || done ? [] : l.places.map((p) => ({ ...p, idx: fields++ }));
    return { ...l, done, rows };
  });
  return (
    <>
      <PageHeader
        title={`Kit for ${kit.number}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={kit.status} />
            <span>
              {kit.sku} {kit.name} · {fmtQty(kit.qty)} {kit.uom} · due {fmtDate(kit.due) || "—"}
            </span>
          </span>
        }
        crumbs={[
          { href: "/work-orders/clear", label: "Clear to build" },
          { href: `/work-orders/${kit.woId}`, label: kit.number },
        ]}
        actions={
          <>
            <LinkButton href={`/print/pick/wo/${kit.woId}`} variant="secondary">
              Pick list
            </LinkButton>
            <LinkButton href={`/work-orders/${kit.woId}`} variant="secondary">
              The job
            </LinkButton>
          </>
        }
      />
      {kit.state === "picked" ? (
        <div className="mb-4 rounded border border-good/30 bg-good-soft px-3 py-2 text-sm text-good" data-kit-state="picked">
          The kit is picked: everything this job pulls from the shelf is issued to it.
        </div>
      ) : kit.state === "nothing" ? (
        <div className="mb-4 rounded border border-line bg-paper px-3 py-2 text-sm text-ink-2" data-kit-state="nothing">
          Nothing to pick: this job&apos;s parts are used up by its steps as they report, or it has no bill of materials.
        </div>
      ) : (
        <div className={`mb-4 rounded border px-3 py-2 text-sm ${short.length ? "border-warn/30 bg-warn-soft text-warn" : "border-line bg-paper text-ink-2"}`} data-kit-state={kit.state}>
          {short.length
            ? `Not everything is here. ${short.map((l) => `${l.sku}: ${qtyWords(l.short, l.uom)} short${l.coming ? `, ${l.coming.words}` : ""}`).join("; ")}. Pick what is here now and the rest when it comes.`
            : "Every part is on the shelf. Pull each one from the place shown, type what was pulled if it differs, and press Picked."}
          {kept.length ? ` Some of what is on the shelf is counted on by jobs due earlier (${kept.map((l) => l.sku).join(", ")}): it is left for them.` : ""}
          {kit.status === "planned" ? " Picking releases the job to the floor." : ""}
        </div>
      )}
      <ActionForm action={pickKitAction} className="space-y-3">
        <input type="hidden" name="workOrderId" value={kit.woId} />
        <Card title="Parts" padded={false}>
          <table className="data" data-kit>
            <thead>
              <tr>
                <th>Part</th>
                <th className="num">Needs</th>
                <th className="num">Issued</th>
                <th>Where it is</th>
                <th className="num w-28">Picked</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) =>
                (l.rows.length ? l.rows : [null]).map((p, i, all) => (
                  <tr key={`${l.materialId}-${i}`} data-part={l.sku} className={l.done ? "text-ink-3" : ""}>
                    {i === 0 ? (
                      <>
                        <td rowSpan={all.length} className="align-top">
                          <Link href={`/items/${l.itemId}`} className="font-medium text-brand hover:underline">
                            {l.sku}
                          </Link>{" "}
                          <span className="text-ink-3">{l.name}</span>
                          {l.suppliedBy ? (
                            <span className="ml-1">
                              <Badge tone="info">supplied by {l.suppliedBy}</Badge>
                            </span>
                          ) : null}
                        </td>
                        <td rowSpan={all.length} className="num whitespace-nowrap align-top">
                          {qtyWords(l.required, l.uom)}
                        </td>
                        <td rowSpan={all.length} className={`num whitespace-nowrap align-top ${l.done ? "text-good" : ""}`}>
                          {fmtQty(l.issued)}
                        </td>
                      </>
                    ) : null}
                    <td className="whitespace-nowrap">
                      {l.automatic ? (
                        <span className="text-ink-3">used at step {l.step}, issued as it reports</span>
                      ) : l.done ? (
                        <span className="text-good">picked</span>
                      ) : p ? (
                        <>
                          <span className="font-mono text-xs">{p.code}</span>
                          {p.lot ? <span className="text-ink-2"> · lot {p.lot}</span> : null}
                          <span className="text-ink-3"> · {qtyWords(p.qty, l.uom)} there</span>
                          {i === all.length - 1 && l.kept > 0 ? <div className="text-ink-2">{qtyWords(l.kept, l.uom)} of it kept for jobs due earlier</div> : null}
                          {i === all.length - 1 && l.short > 0 ? (
                            <div className="text-warn">
                              {qtyWords(l.short, l.uom)} short{l.coming ? `: ${l.coming.words}${l.suppliedBy ? "" : `, ${fmtDay(l.coming.on)}`}` : ""}
                            </div>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-warn">
                          none on the shelf{l.coming ? `: ${l.coming.words}${l.suppliedBy ? "" : `, ${fmtDay(l.coming.on)}`}` : ""}
                        </span>
                      )}
                    </td>
                    <td className="num">
                      {p && mayPick ? (
                        <>
                          <input type="hidden" name={`lines[${p.idx}][itemId]`} value={l.itemId} />
                          <input type="hidden" name={`lines[${p.idx}][locationId]`} value={p.locationId} />
                          <input type="hidden" name={`lines[${p.idx}][lotNumber]`} value={p.lot ?? ""} />
                          <Input name={`lines[${p.idx}][qty]`} type="number" step="0.0001" min="0" max={p.qty} defaultValue={p.pick} className="text-right" aria-label={`${l.sku} picked from ${p.code}${p.lot ? ` lot ${p.lot}` : ""}`} />
                        </>
                      ) : null}
                    </td>
                  </tr>
                )),
              )}
              {!kit.lines.length ? (
                <tr>
                  <td colSpan={5} className="text-ink-3">
                    This job has no parts on it.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
        {mayPick && fields > 0 ? (
          <div className="flex items-center gap-3">
            <SubmitButton>Picked</SubmitButton>
            <span className="text-sm text-ink-3">Issues what is typed to {kit.number}, from each place and lot shown.</span>
          </div>
        ) : null}
      </ActionForm>
    </>
  );
}
