import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { items } from "@/lib/db/schema";
import { fmtQty } from "@/lib/money";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import Link from "@/components/ui/link";
import { Stepper } from "@/components/go/controls";
import { GoCard, GoPage, Label, bigInput, bigSelect } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goMoveAction } from "@/modules/frontline/actions";
import { resolveCode } from "@/modules/frontline/resolve";
import { homeLocation, itemStock, stockLocations } from "@/modules/frontline/work";

/** Move stock between two places: scan the product, pick where from and where to, how many. */
export default async function MovePage({ searchParams }: { searchParams: Promise<{ item?: string; code?: string; to?: string; from?: string; lot?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireGo();
  const db = await getDb();
  let itemId = sp.item && /^[0-9a-f-]{36}$/i.test(sp.item) ? sp.item : null;
  let notFoundCode: string | null = null;
  if (!itemId && sp.code) {
    const hit = await resolveCode(db, ctx.orgId, sp.code);
    if (hit?.kind === "item") itemId = hit.id;
    else notFoundCode = sp.code;
  }
  const [item] = itemId
    ? await db
        .select()
        .from(items)
        .where(and(eq(items.id, itemId), eq(items.orgId, ctx.orgId)))
    : [];
  if (!item) {
    return (
      <GoPage title="Move stock" back={{ href: "/go", label: "Home" }}>
        {notFoundCode ? <p className="rounded-lg border border-bad/30 bg-bad-soft px-4 py-3 text-base text-bad">Nothing here has the code {notFoundCode}.</p> : null}
        <GoCard title="What are you moving?">
          <form action="/go/move" className="space-y-3">
            {sp.to ? <input type="hidden" name="to" value={sp.to} /> : null}
            <input name="code" className={bigInput} placeholder="Product code or barcode" autoCapitalize="characters" autoComplete="off" autoFocus />
            <button className="h-14 w-full rounded-lg bg-brand text-lg font-semibold text-white">Next</button>
          </form>
          <Link href="/go/scan" className="mt-3 flex h-14 items-center justify-center rounded-lg border border-line bg-white text-lg">
            Scan the label instead
          </Link>
        </GoCard>
      </GoPage>
    );
  }
  const [stock, locs, home] = await Promise.all([itemStock(db, ctx.orgId, item.id), stockLocations(db, ctx.orgId), homeLocation(db, ctx.orgId, ctx.device.locationId)]);
  const fullest = [...stock].sort((a, b) => b.qty - a.qty)[0];
  const from = sp.from ?? fullest?.locationId ?? home ?? "";
  const to = sp.to ?? (home && home !== from ? home : (locs.find((l) => l.id !== from)?.id ?? ""));
  const lots = [...new Set(stock.filter((s) => s.lotNumber).map((s) => s.lotNumber as string))];
  return (
    <GoPage title="Move stock" back={{ href: `/go/item/${item.id}`, label: item.sku }}>
      <GoCard>
        <div className="text-lg font-semibold">
          {item.sku} · {item.name}
        </div>
        <div className="mt-1 space-y-0.5 text-base text-ink-2">
          {stock.length
            ? stock.map((s) => <div key={`${s.locationId}-${s.lotNumber}`}>{`${s.code}${s.lotNumber ? ` · lot ${s.lotNumber}` : ""}: ${fmtQty(s.qty)} ${item.uom}`}</div>)
            : "None on the shelf by the book."}
        </div>
      </GoCard>
      <ActionForm action={goMoveAction} className="space-y-3" large>
        <input type="hidden" name="itemId" value={item.id} />
        <div>
          <Label>From</Label>
          <select name="fromLocationId" defaultValue={from} className={bigSelect}>
            {locs.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} · {l.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label>To</Label>
          <select name="toLocationId" defaultValue={to} className={bigSelect}>
            {locs.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} · {l.name}
              </option>
            ))}
          </select>
        </div>
        {lots.length ? (
          <div>
            <Label>Lot</Label>
            <select name="lotNumber" defaultValue={sp.lot ?? lots[0]} className={bigSelect}>
              {lots.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div>
          <Label>How many ({item.uom})</Label>
          <Stepper name="qty" label="quantity" defaultValue={1} />
        </div>
        <SubmitButton size="lg" className="w-full">
          Move
        </SubmitButton>
      </ActionForm>
    </GoPage>
  );
}
