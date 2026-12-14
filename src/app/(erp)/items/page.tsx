import Link from "@/components/ui/link";
import { eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { customerParts } from "@/lib/db/schema";
import { stockSummary } from "@/modules/inventory/service";
import { orgModes } from "@/modules/platform/service";
import { Card, EmptyState, PageHeader, Badge, Tabs } from "@/components/ui/page";
import { LinkButton } from "@/components/ui/button";
import { fmtMoney, fmtQty, fmtCost } from "@/lib/money";
import { keepsStock, labelsFor, typeLabel } from "@/lib/modes";
import { itemTabs } from "./tabs";

export const metadata = { title: "Items" };

export default async function ItemsPage({ searchParams }: { searchParams: Promise<{ q?: string; type?: string }> }) {
  const { q, type } = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const modes = await orgModes(db, ctx.orgId);
  const words = labelsFor(modes);
  const stocked = keepsStock(modes);
  let rows = await stockSummary(db, ctx.orgId);
  if (q) {
    const needle = q.toLowerCase();
    // A customer's own number for a part finds it too.
    const theirs = new Set((await db.select({ itemId: customerParts.itemId, partNumber: customerParts.partNumber }).from(customerParts).where(eq(customerParts.orgId, ctx.orgId))).filter((c) => c.partNumber.toLowerCase().includes(needle)).map((c) => c.itemId));
    rows = rows.filter((r) => r.sku.toLowerCase().includes(needle) || r.name.toLowerCase().includes(needle) || (r.category ?? "").toLowerCase().includes(needle) || theirs.has(r.itemId));
  }
  if (type) rows = rows.filter((r) => r.type === type);
  // Outside a factory the list reads as a price list: what it sells for, what it costs, what is left.
  if (!modes.make) rows = [...rows].sort((a, b) => Number(Number(b.salesPrice) > 0) - Number(Number(a.salesPrice) > 0) || (a.category ?? "").localeCompare(b.category ?? "") || a.name.localeCompare(b.name));
  const types = modes.make ? ["make", "buy", "phantom", "service"] : ["make", "buy", "service"];
  return (
    <>
      <PageHeader title={words.itemsTitle} description={`${rows.length} ${words.item}s`} actions={<LinkButton href="/items/new">New {words.item}</LinkButton>} />
      <Tabs tabs={itemTabs(modes)} current="/items" />
      <form className="mb-3 flex gap-2">
        <input name="q" defaultValue={q ?? ""} placeholder={modes.make ? "Search SKU, name or a customer's number" : "Search name, code or category"} className="w-64 rounded border border-line bg-white px-3 py-1.5 text-sm" />
        <select name="type" defaultValue={type ?? ""} className="rounded border border-line bg-white px-2 py-1.5 text-sm">
          <option value="">All types</option>
          {types.map((t) => (
            <option key={t} value={t} className="capitalize">
              {typeLabel(t, modes).replace(/^./, (c) => c.toUpperCase())}
            </option>
          ))}
        </select>
        <button className="rounded border border-line bg-white px-3 py-1.5 text-sm">Filter</button>
      </form>
      {rows.length ? (
        <Card padded={false}>
          <table className="data">
            {modes.make ? (
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Name</th>
                  <th>Type</th>
                  <th>UoM</th>
                  <th className="num">On hand</th>
                  <th className="num">Avg cost</th>
                  <th className="num">Stock value</th>
                  <th className="num">Reorder pt</th>
                </tr>
              </thead>
            ) : (
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Code</th>
                  <th>Category</th>
                  <th>Kind</th>
                  <th className="num">Price</th>
                  <th className="num">Cost</th>
                  <th className="num">Margin</th>
                  {stocked ? <th className="num">On hand</th> : null}
                  {stocked ? <th className="num">Reorder at</th> : null}
                </tr>
              </thead>
            )}
            <tbody>
              {rows.map((r) => {
                if (modes.make)
                  return (
                    <tr key={r.itemId}>
                      <td>
                        <Link href={`/items/${r.itemId}`} className="font-medium text-brand hover:underline">
                          {r.sku}
                        </Link>
                      </td>
                      <td>{r.name}</td>
                      <td>{r.ownerCustomerId ? <Badge tone="info">customer&apos;s</Badge> : <Badge tone={r.type === "make" ? "info" : "neutral"}>{r.type}</Badge>}</td>
                      <td>{r.uom}</td>
                      <td className={`num ${r.onHand < Number(r.reorderPoint) ? "text-warn" : ""}`}>{fmtQty(r.onHand)}</td>
                      <td className="num">{r.ownerCustomerId ? <span className="text-ink-3">theirs</span> : fmtCost(r.avgCost)}</td>
                      <td className="num">{r.ownerCustomerId ? <span className="text-ink-3">off the books</span> : fmtMoney(r.value)}</td>
                      <td className="num">{fmtQty(r.reorderPoint)}</td>
                    </tr>
                  );
                const price = Number(r.salesPrice);
                // Something made from a recipe costs what its recipe costs; anything else, what was paid for it.
                const cost = r.type === "make" ? Number(r.standardCost) : Number(r.avgCost) || Number(r.standardCost);
                const kept = r.type === "buy";
                return (
                  <tr key={r.itemId}>
                    <td>
                      <Link href={`/items/${r.itemId}`} className="font-medium text-brand hover:underline">
                        {r.name}
                      </Link>
                    </td>
                    <td className="mono text-xs text-ink-3">{r.sku}</td>
                    <td className="text-ink-2">{r.category ?? ""}</td>
                    <td>
                      <Badge tone={r.type === "make" ? "info" : "neutral"}>{typeLabel(r.type, modes)}</Badge>
                    </td>
                    <td className="num">{price > 0 ? fmtMoney(price) : <span className="text-ink-3">not sold</span>}</td>
                    <td className="num">{cost > 0 ? fmtMoney(cost) : "—"}</td>
                    <td className="num">{price > 0 && cost > 0 ? `${(((price - cost) / price) * 100).toFixed(0)}%` : "—"}</td>
                    {stocked ? <td className={`num ${kept && r.onHand < Number(r.reorderPoint) ? "text-warn" : ""}`}>{kept ? `${fmtQty(r.onHand)} ${r.uom}` : "—"}</td> : null}
                    {stocked ? <td className="num">{kept && Number(r.reorderPoint) > 0 ? fmtQty(r.reorderPoint) : "—"}</td> : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      ) : (
        <EmptyState
          title={`No ${words.item}s yet`}
          hint={modes.make ? "Create parts and assemblies, or import your item list." : "Add what you sell, or import your price list."}
          action={<LinkButton href="/items/new">New {words.item}</LinkButton>}
        />
      )}
    </>
  );
}
