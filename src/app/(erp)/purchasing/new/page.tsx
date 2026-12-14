import { requireOrg } from "@/lib/tenancy";
import { getDb } from "@/lib/db";
import { pickItems, pickVendors } from "@/lib/pick";
import { PageHeader } from "@/components/ui/page";
import { PoForm } from "@/components/forms/po-form";
import { companyShipTo, vendorPriceList } from "@/modules/purchasing/service";
import { buyUnit, costPerBuy, toBuy } from "@/lib/units";

export const metadata = { title: "New purchase order" };

export default async function NewPoPage({ searchParams }: { searchParams: Promise<{ vendorId?: string; itemId?: string; workOrderId?: string; qty?: string }> }) {
  const { vendorId, itemId, workOrderId, qty } = await searchParams;
  const ctx = await requireOrg();
  const db = await getDb();
  const [vendorList, itemList, shipTo, prices] = await Promise.all([
    pickVendors(db, ctx.orgId),
    pickItems(db, ctx.orgId, { own: true }),
    companyShipTo(db, ctx.orgId),
    vendorId ? vendorPriceList(db, ctx.orgId, vendorId) : Promise.resolve([]),
  ]);
  const priceHints = Object.fromEntries(prices.map((p) => [p.vi.itemId, { price: Number(p.vi.lastCost), partNo: p.vi.vendorPartNo }]));
  const picked = itemId ? itemList.find((i) => i.id === itemId) : undefined;
  // A quantity in the link is what is needed, in the unit the part is stocked in; the line is written in the unit it is bought in.
  const bought = picked ? buyUnit({ uom: picked.uom ?? "ea", purchaseUom: picked.purchaseUom, purchaseFactor: picked.purchaseFactor }) : null;
  const initialLines =
    picked && bought
      ? [{ itemId: picked.id, description: picked.name, qty: qty && Number(qty) > 0 ? String(toBuy(Number(qty), bought.factor, bought.uom)) : "1", unitPrice: priceHints[picked.id] ? String(priceHints[picked.id].price) : String(costPerBuy(picked.lastCost || picked.standardCost || 0, bought.factor) || "") }]
      : undefined;
  return (
    <>
      <PageHeader title="New purchase order" crumbs={[{ href: "/purchasing", label: "Purchase orders" }]} description={workOrderId ? "Outside processing" : undefined} />
      <PoForm vendors={vendorList} items={itemList} defaults={{ vendorId, workOrderId, initialLines }} priceHints={priceHints} shipTo={shipTo} />
    </>
  );
}
