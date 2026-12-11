/**
 * For checkpoint 8 in the sample companies: a delivery received yesterday
 * and not billed yet, in both shops, so a vendor's bill for it can be read
 * and matched ("Try a sample bill").
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { items, locations, memberships, orgs, purchaseOrderLines, vendorItems, vendors } from "./schema";
import { createPurchaseOrder, receivePurchaseOrder, setPoStatus } from "@/modules/purchasing/service";
import { addDays, today } from "@/lib/money";
import { JOB_SHOP } from "./seed-jobshop";

async function receivedNotBilled(db: DbOrTx, orgName: string) {
  const [org] = await db.select().from(orgs).where(eq(orgs.name, orgName));
  if (!org) return;
  const [owner] = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.orgId, org.id), eq(memberships.role, "owner"))).limit(1);
  const actor = { orgId: org.id, userId: owner.userId };
  // The vendor with the most stocked items on its price list, and three of them.
  const offers = await db
    .select({ vendorId: vendorItems.vendorId, itemId: vendorItems.itemId, part: vendorItems.vendorPartNo, cost: vendorItems.lastCost, min: vendorItems.minQty, sku: items.sku })
    .from(vendorItems)
    .innerJoin(items, eq(items.id, vendorItems.itemId))
    .innerJoin(vendors, eq(vendors.id, vendorItems.vendorId))
    .where(and(eq(vendorItems.orgId, org.id), eq(items.status, "active"), inArray(items.type, ["buy"])))
    .orderBy(asc(items.sku));
  const byVendor = new Map<string, typeof offers>();
  for (const o of offers) byVendor.set(o.vendorId, [...(byVendor.get(o.vendorId) ?? []), o]);
  const [vendorId, list] = [...byVendor.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (!vendorId || !list?.length) return;
  const picks = list.filter((o) => Number(o.cost) > 0).slice(0, 3);
  // Into the place most of the company's stock is received, MAIN where there is one.
  const places = await db.select().from(locations).where(and(eq(locations.orgId, org.id), eq(locations.active, true), eq(locations.type, "stock"))).orderBy(asc(locations.code));
  const main = places.find((l) => l.code === "MAIN") ?? places[0];
  const ordered = addDays(today(), -6);
  const po = await createPurchaseOrder(db, actor, {
    vendorId,
    orderDate: ordered,
    expectedDate: addDays(today(), -1),
    lines: picks.map((o) => ({ itemId: o.itemId, vendorPartNo: o.part, qty: Math.max(Number(o.min) || 0, 12), unitCost: Number(o.cost) })),
  });
  await setPoStatus(db, actor, po.id, "sent");
  const lines = await db.select({ id: purchaseOrderLines.id, qty: purchaseOrderLines.qty, lineNo: purchaseOrderLines.lineNo, tracked: items.trackLots }).from(purchaseOrderLines).innerJoin(items, eq(items.id, purchaseOrderLines.itemId)).where(eq(purchaseOrderLines.poId, po.id));
  const yesterday = new Date(`${addDays(today(), -1)}T15:00:00Z`);
  // Material kept by lot comes in under the heat number on its tag.
  await receivePurchaseOrder(db, actor, { poId: po.id, receivedAt: yesterday, packingSlip: `PS-${po.number.slice(-4)}`, lines: lines.map((l) => ({ poLineId: l.id, qty: Number(l.qty), locationId: main.id, lotNumber: l.tracked ? `H${po.number.slice(-4)}${l.lineNo}` : null })) });
}

export async function seedReading(db: DbOrTx) {
  await receivedNotBilled(db, "Northline Kitting & Assembly");
  await receivedNotBilled(db, JOB_SHOP);
}
