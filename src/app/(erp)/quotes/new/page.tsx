import { eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { pickCustomers, pickItems, pickVendors, pickWorkCenters } from "@/lib/pick";
import { PageHeader } from "@/components/ui/page";
import { QuoteForm } from "@/components/forms/quote-form";
import { priceHintsByCustomer } from "@/modules/sales/service";
import { partHistories } from "@/modules/sales/history";
import { costModels } from "@/modules/items/service";
import { today } from "@/lib/money";

export const metadata = { title: "New quote" };

export default async function NewQuotePage({ searchParams }: { searchParams: Promise<{ customerId?: string; leadId?: string }> }) {
  const { customerId, leadId } = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const [customerList, itemList, [org], hints, workCenters, vendorList, histories] = await Promise.all([
    pickCustomers(db, ctx.orgId),
    pickItems(db, ctx.orgId, { own: true }),
    db.select().from(orgs).where(eq(orgs.id, ctx.orgId)),
    priceHintsByCustomer(db, ctx.orgId, today()),
    pickWorkCenters(db, ctx.orgId),
    pickVendors(db, ctx.orgId),
    partHistories(db, ctx.orgId),
  ]);
  const costs = await costModels(db, ctx.orgId, org?.settings.overheadPct ?? 0);
  return (
    <>
      <PageHeader title="New quote" crumbs={[{ href: "/quotes", label: "Quotes" }]} />
      <QuoteForm
        customers={customerList}
        items={itemList}
        defaults={{ customerId, leadId }}
        defaultMarginPct={org?.settings.defaultMarginPct ?? 30}
        overheadPct={org?.settings.overheadPct ?? 0}
        hintsByCustomer={hints}
        standardTerms={org?.settings.documents?.quoteTerms}
        costs={costs}
        workCenters={workCenters}
        vendors={vendorList.map((v) => ({ id: v.id, name: v.name }))}
        histories={histories}
      />
    </>
  );
}
