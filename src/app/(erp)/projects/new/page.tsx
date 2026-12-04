import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { pickCustomers } from "@/lib/pick";
import { Card, PageHeader } from "@/components/ui/page";
import { ProjectForm } from "@/components/forms/project-form";

export const metadata = { title: "New project" };

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<{ customerId?: string }> }) {
  const { customerId } = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const customers = await pickCustomers(db, ctx.orgId);
  return (
    <>
      <PageHeader title="New project" crumbs={[{ href: "/projects", label: "Projects" }]} />
      <Card className="max-w-4xl">
        <ProjectForm customers={customers} defaults={{ customerId }} />
      </Card>
    </>
  );
}
