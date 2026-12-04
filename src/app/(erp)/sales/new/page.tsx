import { eq } from "drizzle-orm";
import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { orgs } from "@/lib/db/schema";
import { pickLocations } from "@/lib/pick";
import { EmptyState, PageHeader } from "@/components/ui/page";
import { LinkButton } from "@/components/ui/button";
import { DailySaleForm } from "@/components/forms/daily-sale-form";
import { menuItems } from "@/modules/retail/service";
import { recordDailySaleAction } from "@/modules/retail/actions";
import { today } from "@/lib/money";

export const metadata = { title: "Enter a day" };

export default async function NewDailySalePage() {
  const ctx = await requireOrg();
  const db = await getDb();
  const [menu, [org], locs] = await Promise.all([menuItems(db, ctx.orgId), db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, ctx.orgId)), pickLocations(db, ctx.orgId)]);
  return (
    <>
      <PageHeader title="Enter a day" description="How many of each sold, and what the till took." crumbs={[{ href: "/sales", label: "Daily sales" }]} />
      {menu.length ? (
        <DailySaleForm
          action={recordDailySaleAction}
          menu={menu.map((m) => ({ id: m.id, sku: m.sku, name: m.name, category: m.category, salesPrice: Number(m.salesPrice) }))}
          taxRatePct={Number(org?.settings.defaultTaxRatePct ?? 0)}
          defaultDate={today()}
          locations={locs.filter((l) => l.type === "stock")}
        />
      ) : (
        <EmptyState title="Nothing to sell yet" hint="Give your products a selling price and they appear here." action={<LinkButton href="/items/new">Add a product</LinkButton>} />
      )}
    </>
  );
}
