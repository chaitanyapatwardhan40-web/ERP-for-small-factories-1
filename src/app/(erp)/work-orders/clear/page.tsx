import Link from "@/components/ui/link";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { clearToBuild, type BuildRow } from "@/modules/contract/kits";
import { Badge, Card, EmptyState, PageHeader, Stat, StatusBadge } from "@/components/ui/page";
import { LinkButton } from "@/components/ui/button";
import { fmtDate, fmtDay, fmtQty } from "@/lib/money";
import { qtyWords } from "@/lib/units";

export const metadata = { title: "Clear to build" };

const kitWords = { picked: "kit picked", part: "kit part picked", none: "not picked", nothing: "nothing to pick" } as const;

/**
 * The jobs that could be kitted today, and what the rest wait for. The shelf
 * is handed out in the order the jobs are due, so a part two jobs want counts
 * for the one due first.
 */
export default async function ClearToBuildPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const { rows, today } = await clearToBuild(db, ctx.orgId);
  const picked = rows.filter((r) => r.kit === "picked" || r.kit === "nothing");
  const todo = rows.filter((r) => r.kit !== "picked" && r.kit !== "nothing");
  const clear = todo.filter((r) => r.clear);
  const waiting = todo.filter((r) => !r.clear);
  const onCustomer = waiting.filter((r) => r.waiting.some((w) => w.suppliedBy));
  const table = (list: BuildRow[], kind: "clear" | "waiting" | "picked") => (
    <table className="data" data-build={kind}>
      <thead>
        <tr>
          <th>Job</th>
          <th>Part</th>
          <th className="num">Qty</th>
          <th>For</th>
          <th>Due</th>
          <th>{kind === "waiting" ? "Waiting for" : "Kit"}</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {list.map((r) => (
          <tr key={r.woId} data-job={r.number}>
            <td className="whitespace-nowrap">
              <Link href={`/work-orders/${r.woId}`} className="font-medium text-brand hover:underline">
                {r.number}
              </Link>{" "}
              <StatusBadge status={r.status} />
            </td>
            <td>
              {r.sku} <span className="text-ink-3">{r.name}</span>
            </td>
            <td className="num whitespace-nowrap">{fmtQty(r.qty)}</td>
            <td>{r.customer ?? <span className="text-ink-3">stock</span>}</td>
            <td className={`whitespace-nowrap ${r.due && r.due < today ? "font-medium text-bad" : ""}`}>{fmtDate(r.due) || "—"}</td>
            <td>
              {kind === "waiting" ? (
                <ul className="space-y-0.5" data-waiting>
                  {r.waiting.map((w) => (
                    <li key={`${w.itemId}-${w.sku}`}>
                      {w.itemId ? (
                        <Link href={`/items/${w.itemId}`} className="text-brand hover:underline">
                          {w.sku}
                        </Link>
                      ) : (
                        w.sku
                      )}{" "}
                      <span className="text-ink-2">
                        {qtyWords(w.short, w.uom)} short, {w.words}
                        {w.suppliedBy ? "" : `, ${fmtDay(w.on)}`}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className={r.kit === "part" ? "text-warn" : "text-ink-2"}>{kitWords[r.kit]}</span>
              )}
            </td>
            <td className="whitespace-nowrap text-right">
              {kind === "picked" ? null : (
                <Link href={`/work-orders/${r.woId}/kit`} className="text-brand hover:underline">
                  {kind === "clear" ? "Pick the kit" : r.kit === "part" ? "Pick the rest" : "See the kit"}
                </Link>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <>
      <PageHeader
        title="Clear to build"
        description="Open jobs in the order they are due. A job is clear when every part it still needs is on the shelf today, after the jobs due before it take theirs."
        crumbs={[{ href: "/work-orders", label: "Work orders" }]}
        actions={
          <LinkButton href="/purchasing/shortages" variant="secondary">
            What to buy
          </LinkButton>
        }
      />
      {rows.length ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label="Clear to build" value={clear.length} tone={clear.length ? "good" : undefined} hint="every part is on the shelf" />
            <Stat label="Waiting on parts" value={waiting.length} tone={waiting.length ? "warn" : undefined} hint={onCustomer.length ? `${onCustomer.length} for parts a customer is to send` : "bought or made parts not here yet"} />
            <Stat label="Kit picked" value={picked.length} hint="on the floor, or nothing to pick" />
          </div>
          {clear.length ? (
            <Card title="Clear to build" padded={false} actions={<Badge tone="good">{clear.length}</Badge>}>
              {table(clear, "clear")}
            </Card>
          ) : null}
          {waiting.length ? (
            <Card title="Waiting on parts" padded={false} actions={<Badge tone="warn">{waiting.length}</Badge>}>
              {table(waiting, "waiting")}
            </Card>
          ) : null}
          {picked.length ? (
            <details className="rounded-md border border-line bg-white shadow-xs" data-picked>
              <summary className="cursor-pointer px-4 py-2.5 text-sm font-semibold">
                Kit picked <span className="ml-1 font-normal text-ink-3">{picked.length} on the floor with their parts, or with nothing to pick</span>
              </summary>
              <div className="border-t border-line">{table(picked, "picked")}</div>
            </details>
          ) : null}
        </div>
      ) : (
        <EmptyState title="No open jobs" hint="A job shows here from the day it is created until it is completed." action={<LinkButton href="/work-orders/new">New work order</LinkButton>} />
      )}
    </>
  );
}
