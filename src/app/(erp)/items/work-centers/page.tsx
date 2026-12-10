import { asc, eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { workCenters } from "@/lib/db/schema";
import { Card, PageHeader, Tabs, Badge } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, FormGrid, Input } from "@/components/ui/fields";
import { saveWorkCenterAction } from "@/modules/items/actions";
import Link from "@/components/ui/link";
import { fmtMoney, fmtQty } from "@/lib/money";
import { itemTabs } from "../tabs";
import { orgModes } from "@/modules/platform/service";

export const metadata = { title: "Work centers" };

export default async function WorkCentersPage({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
  const { code } = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const modes = await orgModes(db, ctx.orgId);
  const rows = await db.select().from(workCenters).where(eq(workCenters.orgId, ctx.orgId)).orderBy(asc(workCenters.code));
  const editing = rows.find((w) => w.code === code);
  return (
    <>
      <PageHeader title="Work centers" />
      <Tabs tabs={itemTabs(modes)} current="/items/work-centers" />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <table className="data">
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th className="num">$ / hour</th>
                <th className="num">Hours / day</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((w) => (
                <tr key={w.id}>
                  <td className="font-mono text-xs">{w.code}</td>
                  <td>{w.name}</td>
                  <td className="num">{fmtMoney(w.hourlyRate)}</td>
                  <td className="num">{fmtQty(w.capacityHoursPerDay)}</td>
                  <td className="text-right">
                    {w.active ? null : <Badge tone="bad">inactive</Badge>}{" "}
                    <Link href={`/items/work-centers?code=${encodeURIComponent(w.code)}`} className="text-xs text-brand hover:underline">
                      Change
                    </Link>
                  </td>
                </tr>
              ))}
              {!rows.length ? (
                <tr>
                  <td colSpan={5} className="text-ink-3">
                    No work centers yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          <p className="border-t border-line px-3 py-2 text-xs text-ink-3">
            The rate is what an hour there costs you, the person and the machine together. Quotes, job estimates and the hours clocked on a job all use it. OUT is for steps a vendor does: give the routing step the vendor and its cost per part.
          </p>
        </Card>
        <Card title={editing ? `Change ${editing.code}` : "Add or update"}>
          <ActionForm key={editing?.id ?? "new"} action={saveWorkCenterAction} className="space-y-3">
            <FormGrid cols={2}>
              <Field label="Code">
                <Input name="code" required placeholder="CNC1" defaultValue={editing?.code} />
              </Field>
              <Field label="Name">
                <Input name="name" required placeholder="Haas VF-2" defaultValue={editing?.name} />
              </Field>
              <Field label="$ per hour">
                <Input name="hourlyRate" type="number" step="0.01" defaultValue={editing ? Number(editing.hourlyRate) : 60} />
              </Field>
              <Field label="Hours per day">
                <Input name="capacityHoursPerDay" type="number" step="0.5" defaultValue={editing ? Number(editing.capacityHoursPerDay) : 8} />
              </Field>
            </FormGrid>
            <p className="text-xs text-ink-3">Entering an existing code updates that work center.</p>
            <SubmitButton>Save</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
