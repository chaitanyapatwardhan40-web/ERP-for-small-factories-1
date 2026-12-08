import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { locations } from "@/lib/db/schema";
import { fmtQty } from "@/lib/money";
import { uuidOr404 } from "@/lib/ids";
import Link from "@/components/ui/link";
import { Empty, GoCard, GoPage, GoRow } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goStartCountAction } from "@/modules/frontline/actions";
import { locationStock } from "@/modules/frontline/work";

/** A scanned shelf or bin label: what the book says is here, count it, move something in. */
export default async function LocationGoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireGo();
  const db = await getDb();
  const [loc] = await db
    .select()
    .from(locations)
    .where(and(eq(locations.id, id), eq(locations.orgId, ctx.orgId)));
  if (!loc) notFound();
  const stock = await locationStock(db, ctx.orgId, loc.id);
  return (
    <GoPage title={loc.code} back={{ href: "/go", label: "Home" }}>
      <GoCard>
        <div className="text-lg font-semibold">{loc.name}</div>
        <div className="text-base text-ink-2">
          {stock.length} item{stock.length === 1 ? "" : "s"} here by the book
        </div>
      </GoCard>
      <div className="grid grid-cols-2 gap-3">
        <form action={goStartCountAction}>
          <input type="hidden" name="kind" value="location" />
          <input type="hidden" name="id" value={loc.id} />
          <button className="h-16 w-full rounded-lg bg-brand text-lg font-semibold text-white">Count this place</button>
        </form>
        <Link href={`/go/move?to=${loc.id}`} className="flex h-16 items-center justify-center rounded-lg border border-line bg-white text-lg font-semibold">
          Move something here
        </Link>
      </div>
      {stock.length ? (
        <GoCard title="Here">
          {stock.map((s) => (
            <GoRow
              key={`${s.itemId}-${s.lotNumber}`}
              href={`/go/item/${s.itemId}${s.lotNumber ? `?lot=${encodeURIComponent(s.lotNumber)}` : ""}`}
              title={`${s.sku} · ${fmtQty(s.qty)} ${s.uom}`}
              detail={`${s.name}${s.lotNumber ? ` · lot ${s.lotNumber}` : ""}`}
            />
          ))}
        </GoCard>
      ) : (
        <Empty>Nothing here by the book.</Empty>
      )}
    </GoPage>
  );
}
