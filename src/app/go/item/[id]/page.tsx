import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { items } from "@/lib/db/schema";
import { fmtQty, round4 } from "@/lib/money";
import { uuidOr404 } from "@/lib/ids";
import Link from "@/components/ui/link";
import { Empty, GoCard, GoPage, GoRow } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goStartCountAction } from "@/modules/frontline/actions";
import { itemStock } from "@/modules/frontline/work";

/** A scanned product or lot label: where it is, and the two things people do with it. */
export default async function ItemGoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ lot?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const [item] = await db
    .select()
    .from(items)
    .where(and(eq(items.id, id), eq(items.orgId, ctx.orgId)));
  if (!item) notFound();
  const all = await itemStock(db, ctx.orgId, item.id);
  const lot = sp.lot?.trim() || null;
  const stock = lot ? all.filter((s) => s.lotNumber === lot) : all;
  const total = round4(stock.reduce((sum, s) => sum + s.qty, 0));
  return (
    <GoPage title={item.sku} back={{ href: "/go", label: "Home" }}>
      <GoCard>
        <div className="text-lg font-semibold">{item.name}</div>
        <div className="text-base text-ink-2">
          {lot ? `Lot ${lot} · ` : ""}
          {fmtQty(total)} {item.uom} on hand
        </div>
      </GoCard>
      {stock.length ? (
        <GoCard title="Where it is">
          {stock.map((s) => (
            <GoRow
              key={`${s.locationId}-${s.lotNumber}`}
              href={`/go/move?item=${item.id}&from=${s.locationId}${s.lotNumber ? `&lot=${encodeURIComponent(s.lotNumber)}` : ""}`}
              title={`${s.code} · ${fmtQty(s.qty)} ${item.uom}`}
              detail={`${s.name}${s.lotNumber ? ` · lot ${s.lotNumber}` : ""}`}
              right={<span className="text-base text-brand">Move</span>}
            />
          ))}
        </GoCard>
      ) : (
        <Empty>{lot ? `Nothing from lot ${lot} on the shelf by the book.` : "None on the shelf by the book."}</Empty>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Link href={`/go/move?item=${item.id}${lot ? `&lot=${encodeURIComponent(lot)}` : ""}`} className="flex h-16 items-center justify-center rounded-lg bg-brand text-lg font-semibold text-white">
          Move it
        </Link>
        <form action={goStartCountAction}>
          <input type="hidden" name="kind" value="item" />
          <input type="hidden" name="id" value={item.id} />
          <button className="h-16 w-full rounded-lg border border-line bg-white text-lg font-semibold">Count it</button>
        </form>
      </div>
    </GoPage>
  );
}
