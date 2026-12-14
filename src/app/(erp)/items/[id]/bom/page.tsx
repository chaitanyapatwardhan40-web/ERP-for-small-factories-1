import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { uuidOr404 } from "@/lib/ids";
import { can, requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { bomLines, bomRevisions, customerParts, customers, items, salesOrderLines, salesOrders, workOrders } from "@/lib/db/schema";
import { Badge, Card, PageHeader } from "@/components/ui/page";
import { BomImport } from "@/components/forms/bom-import";
import { fmtDate } from "@/lib/money";

export const metadata = { title: "Bill of materials revisions" };

/** A made part's revisions, and reading the next one from the customer's sheet. */
export default async function BomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [item] = await db.select().from(items).where(and(eq(items.id, id), eq(items.orgId, ctx.orgId)));
  if (!item || (item.type !== "make" && item.type !== "phantom")) notFound();
  const [revs, customerList, theirs, lastOrder] = await Promise.all([
    db.select().from(bomRevisions).where(and(eq(bomRevisions.orgId, ctx.orgId), eq(bomRevisions.itemId, item.id))).orderBy(desc(bomRevisions.createdAt)),
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.orgId, ctx.orgId)).orderBy(asc(customers.name)),
    db.select({ customerId: customerParts.customerId }).from(customerParts).where(and(eq(customerParts.orgId, ctx.orgId), eq(customerParts.itemId, item.id))),
    db
      .select({ customerId: salesOrders.customerId })
      .from(salesOrderLines)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
      .where(and(eq(salesOrderLines.orgId, ctx.orgId), eq(salesOrderLines.itemId, item.id)))
      .orderBy(desc(salesOrders.orderDate))
      .limit(1),
  ]);
  const ids = revs.map((r) => r.id);
  const [lineCounts, jobCounts] = ids.length
    ? await Promise.all([
        db.select({ revId: bomLines.bomRevisionId, n: sql<number>`count(*)`.mapWith(Number) }).from(bomLines).where(inArray(bomLines.bomRevisionId, ids)).groupBy(bomLines.bomRevisionId),
        db
          .select({ revId: workOrders.bomRevisionId, n: sql<number>`count(*)`.mapWith(Number), open: sql<number>`count(*) filter (where ${workOrders.status} in ('planned', 'released', 'in_progress'))`.mapWith(Number) })
          .from(workOrders)
          .where(and(eq(workOrders.orgId, ctx.orgId), inArray(workOrders.bomRevisionId, ids), sql`${workOrders.status} <> 'cancelled'`))
          .groupBy(workOrders.bomRevisionId),
      ])
    : [[], []];
  // Whose sheet it most likely is: the customer who has a number for this part, else who ordered it last.
  const owners = [...new Set(theirs.map((t) => t.customerId))];
  const defaultCustomerId = owners.length === 1 ? owners[0] : (lastOrder[0]?.customerId ?? null);
  return (
    <>
      <PageHeader
        title={`Bill of materials · ${item.sku}`}
        description={item.name}
        crumbs={[
          { href: "/items", label: "Items & BOMs" },
          { href: `/items/${item.id}`, label: item.sku },
        ]}
      />
      <div className="space-y-4">
        <Card title="Revisions" padded={false}>
          <table className="data" data-bom-revs>
            <thead>
              <tr>
                <th>Revision</th>
                <th>In force from</th>
                <th className="num">Lines</th>
                <th>Read from</th>
                <th>Jobs released with it</th>
              </tr>
            </thead>
            <tbody>
              {revs.map((r) => {
                const jobs = jobCounts.find((j) => j.revId === r.id);
                return (
                  <tr key={r.id} data-rev={r.rev}>
                    <td className="whitespace-nowrap">
                      <span className="font-medium">{r.rev}</span>{" "}
                      {r.status === "active" ? <Badge tone="good">in force</Badge> : <Badge>{r.status === "obsolete" ? "replaced" : r.status}</Badge>}
                    </td>
                    <td className="whitespace-nowrap">{fmtDate(r.effectiveFrom ?? r.createdAt)}</td>
                    <td className="num">{lineCounts.find((l) => l.revId === r.id)?.n ?? 0}</td>
                    <td>{r.source ?? <span className="text-ink-3">entered here</span>}</td>
                    <td>
                      {jobs ? (
                        <>
                          {jobs.n}
                          {jobs.open ? <span className="text-ink-2"> · {jobs.open} still open</span> : null}
                        </>
                      ) : (
                        <span className="text-ink-3">none</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!revs.length ? (
                <tr>
                  <td colSpan={5} className="text-ink-3">
                    No bill of materials yet. Read one from a sheet below, or add lines on <Link href={`/items/${item.id}`} className="text-brand hover:underline">the part&apos;s page</Link>.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
        {can(ctx.role, "master.edit") ? (
          <Card title="Read a revision from the customer's sheet">
            <BomImport itemId={item.id} sku={item.sku} customers={customerList} defaultCustomerId={defaultCustomerId} />
          </Card>
        ) : null}
      </div>
    </>
  );
}
