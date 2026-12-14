import { notFound } from "next/navigation";
import { uuidOr404 } from "@/lib/ids";
import { and, asc, eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { customers, items, units, vendors } from "@/lib/db/schema";
import { Card, PageHeader } from "@/components/ui/page";
import { ItemForm } from "@/components/forms/item-form";
import { orgModes } from "@/modules/platform/service";
import { labelsFor } from "@/lib/modes";

export default async function EditItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  uuidOr404(id);
  const ctx = await requireOrg();
  const db = await getDb();
  const [item] = await db.select().from(items).where(and(eq(items.id, id), eq(items.orgId, ctx.orgId)));
  if (!item) notFound();
  const [vendorList, unitRows, customerList] = await Promise.all([
    db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.orgId, ctx.orgId)).orderBy(asc(vendors.name)),
    db.select().from(units).where(eq(units.orgId, ctx.orgId)),
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.orgId, ctx.orgId)).orderBy(asc(customers.name)),
  ]);
  const modes = await orgModes(db, ctx.orgId);
  return (
    <>
      <PageHeader title={`Edit ${modes.make ? item.sku : item.name}`} crumbs={[{ href: "/items", label: labelsFor(modes).items }, { href: `/items/${item.id}`, label: modes.make ? item.sku : item.name }]} />
      <Card>
        <ItemForm item={item} vendorList={vendorList} customerList={customerList} units={unitRows.map((u) => u.code)} modes={modes} />
      </Card>
    </>
  );
}
