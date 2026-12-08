import { getDb } from "@/lib/db";
import { fmtDate, fmtQty } from "@/lib/money";
import { Empty, GoPage, GoRow } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { arriving } from "@/modules/frontline/work";

/** Purchase orders with something still to arrive, soonest first. Or scan the PO in the box. */
export default async function ReceivePage() {
  const ctx = await requireGo();
  const db = await getDb();
  const pos = await arriving(db, ctx.orgId);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <GoPage title="Receive" back={{ href: "/go", label: "Home" }}>
      {pos.length ? (
        <div className="rounded-lg border border-line bg-white px-3">
          {pos.map((p) => (
            <GoRow
              key={p.po.id}
              href={`/go/po/${p.po.id}`}
              title={`${p.po.number} · ${p.vendor}`}
              detail={`${p.openLines} line${p.openLines > 1 ? "s" : ""}, ${fmtQty(p.openQty)} to come${p.po.expectedDate ? ` · due ${fmtDate(p.po.expectedDate)}` : ""}`}
              right={p.po.expectedDate && p.po.expectedDate < today ? <span className="rounded-full bg-warn-soft px-3 py-1 text-sm text-warn">late</span> : null}
            />
          ))}
        </div>
      ) : (
        <Empty>Nothing is due in. Purchase orders show here once they are sent.</Empty>
      )}
    </GoPage>
  );
}
