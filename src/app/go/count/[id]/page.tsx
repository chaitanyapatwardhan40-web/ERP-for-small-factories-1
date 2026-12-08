import { notFound } from "next/navigation";
import { getDb } from "@/lib/db";
import { fmtQty } from "@/lib/money";
import { uuidOr404 } from "@/lib/ids";
import Link from "@/components/ui/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { KeyPad, Stepper } from "@/components/go/controls";
import { Flash, GoCard, GoPage, Label, bigInput, bigSelect } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goCountAction, goCountFoundAction } from "@/modules/frontline/actions";
import { CountError, booksNow, countDetail } from "@/modules/counts/service";
import { stockLocations } from "@/modules/frontline/work";

/**
 * Counting a sheet on a tablet: one line at a time, shelf order, the number
 * typed on a keypad. A blind sheet never shows what the book says.
 */
export default async function CountSheetPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ line?: string; done?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const detail = await countDetail(db, ctx.orgId, id).catch((e) => {
    if (e instanceof CountError) return null;
    throw e;
  });
  if (!detail) notFound();
  const { session: s, lines } = detail;
  const open = s.status === "open" || s.status === "review";
  const left = lines.filter((l) => l.status === "pending" || l.status === "recount");
  const current = (sp.line ? lines.find((l) => l.id === sp.line) : null) ?? left[0] ?? null;
  const [locs, books] = await Promise.all([stockLocations(db, ctx.orgId), s.blind ? Promise.resolve(new Map<string, number>()) : booksNow(db, ctx.orgId, s.id)]);
  const counted = lines.length - left.length;
  return (
    <GoPage title={`${s.number} · ${s.scope}`} back={{ href: "/go/counts", label: "Count" }}>
      <Flash message={sp.done} />
      <div>
        <div className="mb-1 flex justify-between text-base text-ink-2">
          <span>
            {counted} of {lines.length} counted
          </span>
          {s.blind ? <span>Blind count</span> : null}
        </div>
        <div className="h-3 overflow-hidden rounded-full bg-paper">
          <div className="h-full bg-brand" style={{ width: `${lines.length ? Math.round((counted / lines.length) * 100) : 0}%` }} />
        </div>
      </div>

      {!open ? (
        <GoCard>
          <p className="text-base text-ink-2">{s.status === "posted" ? "This sheet is posted. Thank you." : "This sheet was cancelled."}</p>
        </GoCard>
      ) : current ? (
        <GoCard tone="live" title={current.status === "recount" ? "Count this again" : "Count this"}>
          <div className="mb-3 space-y-1">
            <div className="text-3xl font-semibold">{current.location}</div>
            <div className="text-xl font-semibold">{current.sku}</div>
            <div className="text-base text-ink-2">
              {current.name}
              {current.lotNumber ? ` · lot ${current.lotNumber}` : ""} · in {current.uom}
            </div>
            {!s.blind ? <div className="text-base text-ink-3">The book says {fmtQty(books.get(current.id) ?? 0)}</div> : null}
            {current.countedQty !== null ? <div className="text-base text-ink-3">You counted {fmtQty(current.countedQty)}; enter it again to change it.</div> : null}
          </div>
          <ActionForm action={goCountAction} large>
            <input type="hidden" name="lineId" value={current.id} />
            <input type="hidden" name="sessionId" value={s.id} />
            <KeyPad key={current.id} name="countedQty" label={`How many ${current.sku} at ${current.location}`} submitLabel="Save count" maxLength={10} autoFocus />
          </ActionForm>
        </GoCard>
      ) : (
        <GoCard tone="live" title="Every line is counted">
          <p className="text-base">The office reviews the differences and posts the sheet. Tap a line below to change a count.</p>
          <Link href="/go" className="mt-3 flex h-14 items-center justify-center rounded-lg bg-brand text-lg font-semibold text-white">
            Done
          </Link>
        </GoCard>
      )}

      {open ? (
        <GoCard title="The sheet">
          <ol className="divide-y divide-line">
            {lines.map((l) => (
              <li key={l.id}>
                <Link href={`/go/count/${s.id}?line=${l.id}`} className={`flex min-h-14 items-center justify-between gap-3 py-2 ${l.id === current?.id ? "font-semibold" : ""}`}>
                  <span className="min-w-0">
                    <span className="block truncate text-base">
                      {l.location} · {l.sku}
                      {l.lotNumber ? ` · ${l.lotNumber}` : ""}
                    </span>
                    {l.added ? <span className="block text-sm text-ink-3">Found, not on the sheet</span> : null}
                  </span>
                  <span className={`shrink-0 text-base ${l.countedQty === null ? "text-ink-3" : "text-good"}`}>
                    {l.countedQty === null ? (l.status === "recount" ? "again" : "to count") : `${fmtQty(l.countedQty)} ✓`}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </GoCard>
      ) : null}

      {open ? (
        <GoCard title="Found something not on the sheet?">
          <ActionForm action={goCountFoundAction} className="space-y-3" large>
            <input type="hidden" name="sessionId" value={s.id} />
            <input name="code" className={bigInput} placeholder="Product code or barcode" autoCapitalize="characters" autoComplete="off" required />
            <div>
              <Label>Where</Label>
              <select name="locationId" defaultValue={s.locationId ?? current?.locationId ?? ""} className={bigSelect}>
                {locs.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
              </select>
            </div>
            <input name="lotNumber" className={bigInput} placeholder="Lot number, if it has one" autoComplete="off" />
            <div>
              <Label>How many</Label>
              <Stepper name="countedQty" label="found" defaultValue={1} />
            </div>
            <SubmitButton size="lg" variant="secondary" className="w-full">
              Add to the sheet
            </SubmitButton>
          </ActionForm>
        </GoCard>
      ) : null}
    </GoPage>
  );
}
