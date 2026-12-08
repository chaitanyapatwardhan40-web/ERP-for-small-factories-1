import { getDb } from "@/lib/db";
import { today } from "@/lib/money";
import { GoCard, GoPage, GoRow, Empty, Flash } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { toShip } from "@/modules/frontline/work";

/** What goes out: shipments the office packed, then orders with something left to ship. */
export default async function ShipListPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireGo();
  const db = await getDb();
  const { orders, drafts } = await toShip(db, ctx.orgId);
  const now = today();
  return (
    <GoPage title="Ship" back={{ href: "/go", label: "Home" }}>
      <Flash message={sp.done} />
      {drafts.length ? (
        <GoCard title="Packed, ready to go">
          {drafts.map((d) => (
            <GoRow key={d.s.id} href={`/go/ship/s/${d.s.id}`} title={`${d.s.number} · ${d.customer}`} detail={`${d.order}${d.s.carrier ? ` · ${d.s.carrier}` : ""}`} />
          ))}
        </GoCard>
      ) : null}
      {[
        { title: "Ready to ship", list: orders.filter((o) => o.ready) },
        { title: "Part of it on the shelf", list: orders.filter((o) => !o.ready && o.partly) },
        { title: "Waiting for stock", list: orders.filter((o) => !o.ready && !o.partly) },
      ]
        .filter((g) => g.list.length)
        .map((g) => (
          <GoCard key={g.title} title={g.title}>
            {g.list.map((o) => (
              <GoRow
                key={o.o.id}
                href={`/go/ship/o/${o.o.id}`}
                title={`${o.o.number} · ${o.customer}`}
                detail={`${o.openLines} line${o.openLines > 1 ? "s" : ""}${o.o.promisedDate ? ` · promised ${o.o.promisedDate}` : ""}`}
                right={o.o.promisedDate && o.o.promisedDate < now ? <span className="rounded-full bg-bad-soft px-3 py-1 text-sm font-medium text-bad">late</span> : undefined}
              />
            ))}
          </GoCard>
        ))}
      {!drafts.length && !orders.length ? <Empty>Nothing waiting to ship.</Empty> : null}
    </GoPage>
  );
}
