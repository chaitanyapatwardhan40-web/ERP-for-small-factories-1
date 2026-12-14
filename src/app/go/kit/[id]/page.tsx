import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { fmtQty } from "@/lib/money";
import { qtyWords } from "@/lib/units";
import { uuidOr404 } from "@/lib/ids";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Stepper } from "@/components/go/controls";
import { Flash, GoCard, GoPage } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goPickKitAction } from "@/modules/frontline/actions";
import { kitFor } from "@/modules/contract/kits";

/** A job's kit on the floor: each part, the place and lot to pull it from, and what was pulled. */
export default async function KitPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ done?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const kit = await kitFor(db, ctx.orgId, id);
  if (!kit) notFound();
  const open = ["planned", "released", "in_progress"].includes(kit.status);
  let fields = 0;
  const lines = kit.lines
    .filter((l) => !l.automatic)
    .map((l) => ({ ...l, rows: l.need > 0 ? l.places.map((p) => ({ ...p, idx: fields++ })) : [] }));
  const short = lines.filter((l) => l.short > 0);
  return (
    <GoPage title={`Kit · ${kit.number}`} back={{ href: `/go/wo/${kit.woId}`, label: kit.number }}>
      <Flash message={sp.done} />
      <GoCard>
        <div className="text-lg font-semibold">
          {kit.sku} · {kit.name}
        </div>
        <div className="text-base text-ink-2" data-kit-state={kit.state}>
          {fmtQty(kit.qty)} {kit.uom} · {kit.state === "picked" ? "kit picked" : kit.state === "part" ? "kit part picked" : kit.state === "nothing" ? "nothing to pick" : "kit not picked"}
        </div>
        {short.length ? <p className="mt-2 text-sm text-warn">Not all here: {short.map((l) => `${l.sku} ${qtyWords(l.short, l.uom)} short${l.coming ? `, ${l.coming.words}` : ""}`).join("; ")}.</p> : null}
      </GoCard>
      {open && fields > 0 ? (
        <ActionForm action={goPickKitAction} className="space-y-3" large>
          <input type="hidden" name="workOrderId" value={kit.woId} />
          {lines
            .filter((l) => l.rows.length)
            .map((l) => (
              <GoCard key={l.materialId} title={l.sku}>
                <p className="mb-2 text-sm text-ink-3">
                  {l.name} · needs {qtyWords(l.need, l.uom)}
                  {l.suppliedBy ? ` · supplied by ${l.suppliedBy}` : ""}
                </p>
                <div className="space-y-3">
                  {l.rows.map((p) => (
                    <div key={p.idx} data-place={`${l.sku} ${p.code}${p.lot ? ` ${p.lot}` : ""}`}>
                      <div className="mb-1 text-base">
                        <span className="font-semibold">{p.code}</span>
                        {p.lot ? ` · lot ${p.lot}` : ""} <span className="text-ink-3">· {qtyWords(p.qty, l.uom)} there</span>
                      </div>
                      <input type="hidden" name={`lines[${p.idx}][itemId]`} value={l.itemId} />
                      <input type="hidden" name={`lines[${p.idx}][locationId]`} value={p.locationId} />
                      <input type="hidden" name={`lines[${p.idx}][lotNumber]`} value={p.lot ?? ""} />
                      <Stepper name={`lines[${p.idx}][qty]`} label={`${l.sku} picked from ${p.code}${p.lot ? ` lot ${p.lot}` : ""}`} defaultValue={p.pick} />
                    </div>
                  ))}
                </div>
              </GoCard>
            ))}
          <SubmitButton size="lg" className="w-full">
            Picked
          </SubmitButton>
          {kit.status === "planned" ? <p className="text-sm text-ink-3">Picking releases the job to the floor.</p> : null}
        </ActionForm>
      ) : (
        <GoCard>
          <p className="text-base text-ink-2">{kit.state === "picked" || kit.state === "nothing" ? "Nothing left to pull for this job." : "Nothing this job needs is on the shelf yet."}</p>
        </GoCard>
      )}
    </GoPage>
  );
}
