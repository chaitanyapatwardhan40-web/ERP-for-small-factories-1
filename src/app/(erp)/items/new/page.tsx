import { asc, eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { customers, units, vendors } from "@/lib/db/schema";
import { Card, PageHeader } from "@/components/ui/page";
import { ItemForm } from "@/components/forms/item-form";
import { orgModes } from "@/modules/platform/service";
import { labelsFor } from "@/lib/modes";

export const metadata = { title: "New item" };

export default async function NewItemPage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const [vendorList, unitRows, customerList] = await Promise.all([
    db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.orgId, ctx.orgId)).orderBy(asc(vendors.name)),
    db.select().from(units).where(eq(units.orgId, ctx.orgId)),
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.orgId, ctx.orgId)).orderBy(asc(customers.name)),
  ]);
  const modes = await orgModes(db, ctx.orgId);
  const words = labelsFor(modes);
  return (
    <>
      <PageHeader title={`New ${words.item}`} crumbs={[{ href: "/items", label: words.items }]} />
      <Card>
        <ItemForm vendorList={vendorList} customerList={customerList} units={unitRows.map((u) => u.code)} modes={modes} />
      </Card>
    </>
  );
}
