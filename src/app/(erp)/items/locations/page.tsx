import { asc, eq, sql } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { inventoryTransactions, locations } from "@/lib/db/schema";
import { LinkButton } from "@/components/ui/button";
import { addDays, today } from "@/lib/money";
import { accuracyByLocation } from "@/modules/counts/service";
import { Card, PageHeader, Tabs, Badge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, FormGrid, Input, Select } from "@/components/ui/fields";
import { saveLocationAction } from "@/modules/items/actions";
import { itemTabs } from "../tabs";
import { orgModes } from "@/modules/platform/service";

export const metadata = { title: "Locations" };

export default async function LocationsPage({ searchParams }: { searchParams: Promise<{ l?: string }> }) {
  const { l: picked } = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const modes = await orgModes(db, ctx.orgId);
  // Products with stock at each place, by the book.
  const held = db
    .select({ locationId: inventoryTransactions.locationId, itemId: inventoryTransactions.itemId })
    .from(inventoryTransactions)
    .where(eq(inventoryTransactions.orgId, ctx.orgId))
    .groupBy(inventoryTransactions.locationId, inventoryTransactions.itemId)
    .having(sql`abs(sum(${inventoryTransactions.qty})) > 0.00001`)
    .as("held");
  const [rows, stocked, accuracy] = await Promise.all([
    db.select().from(locations).where(eq(locations.orgId, ctx.orgId)).orderBy(asc(locations.code)),
    db.select({ locationId: held.locationId, n: sql<number>`count(*)`.mapWith(Number) }).from(held).groupBy(held.locationId),
    accuracyByLocation(db, ctx.orgId, addDays(today(), -90)),
  ]);
  return (
    <>
      <PageHeader
        title="Stock locations"
        actions={
          <LinkButton href="/print/labels?kind=location" variant="secondary">
            Print shelf labels
          </LinkButton>
        }
      />
      <Tabs tabs={itemTabs(modes)} current="/items/locations" />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <table className="data">
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Type</th>
                <th className="num">Products</th>
                <th className="num">Count accuracy</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => {
                const acc = accuracy.find((a) => a.locationId === l.id);
                return (
                  <tr key={l.id} id={l.code} className={picked === l.id ? "bg-brand-soft" : ""}>
                    <td className="font-mono text-xs">{l.code}</td>
                    <td>{l.name}</td>
                    <td>{l.type === "customer" ? "customers' parts" : l.type}</td>
                    <td className="num">{stocked.find((x) => x.locationId === l.id)?.n ?? 0}</td>
                    <td className="num" title={acc ? `${acc.right} of ${acc.lines} lines right in 90 days` : "Not counted in 90 days"}>
                      {acc?.pct == null ? "—" : `${Math.round(acc.pct)}%`}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      {l.active ? null : <Badge tone="bad">inactive</Badge>}{" "}
                      <a href={`/print/labels?kind=location&id=${l.id}`} className="text-xs text-brand hover:underline">
                        Label
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
        <Card title="Add location">
          <ActionForm action={saveLocationAction} className="space-y-3">
            <FormGrid cols={2}>
              <Field label="Code">
                <Input name="code" required placeholder="RACK-A" />
              </Field>
              <Field label="Name">
                <Input name="name" required />
              </Field>
              <Field label="Type">
                <Select name="type" defaultValue="stock">
                  <option value="stock">Stock</option>
                  <option value="wip">WIP / floor</option>
                  <option value="staging">Staging</option>
                  <option value="shipping">Shipping</option>
                  <option value="quarantine">Quarantine</option>
                  <option value="customer">Customers&apos; parts</option>
                </Select>
              </Field>
            </FormGrid>
            <SubmitButton>Save</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
