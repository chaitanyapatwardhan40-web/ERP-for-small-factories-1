import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, employees, items, locations, vendors, workCenters } from "@/lib/db/schema";
import type { PickItem } from "@/components/forms/line-editor";

/**
 * Lightweight lists for selects. Small shops have hundreds of items, not millions.
 * `own` leaves out parts a customer supplies: those are never bought, sold or priced.
 */
export async function pickItems(db: DbOrTx, orgId: string, opts: { own?: boolean } = {}): Promise<PickItem[]> {
  const rows = await db
    .select({ id: items.id, sku: items.sku, name: items.name, type: items.type, uom: items.uom, purchaseUom: items.purchaseUom, purchaseFactor: items.purchaseFactor, revision: items.revision, salesPrice: items.salesPrice, standardCost: items.standardCost, lastCost: items.lastCost, avgCost: items.avgCost })
    .from(items)
    .where(and(eq(items.orgId, orgId), eq(items.status, "active"), opts.own ? isNull(items.ownerCustomerId) : undefined))
    .orderBy(asc(items.sku));
  return rows.map((r) => ({ ...r, purchaseFactor: Number(r.purchaseFactor), salesPrice: Number(r.salesPrice), standardCost: Number(r.standardCost), lastCost: Number(r.lastCost), avgCost: Number(r.avgCost) }));
}

export async function pickCustomers(db: DbOrTx, orgId: string) {
  return db.select({ id: customers.id, name: customers.name, code: customers.code }).from(customers).where(and(eq(customers.orgId, orgId), eq(customers.active, true))).orderBy(asc(customers.name));
}

/** Work centers with their rates, for pricing an estimate's steps. */
export async function pickWorkCenters(db: DbOrTx, orgId: string) {
  const rows = await db.select({ id: workCenters.id, code: workCenters.code, name: workCenters.name, rate: workCenters.hourlyRate }).from(workCenters).where(and(eq(workCenters.orgId, orgId), eq(workCenters.active, true))).orderBy(asc(workCenters.code));
  return rows.map((r) => ({ ...r, rate: Number(r.rate) }));
}

export async function pickVendors(db: DbOrTx, orgId: string) {
  return db.select({ id: vendors.id, name: vendors.name, code: vendors.code, leadTimeDays: vendors.leadTimeDays, termsDays: vendors.termsDays, shipVia: vendors.shipVia }).from(vendors).where(and(eq(vendors.orgId, orgId), eq(vendors.active, true))).orderBy(asc(vendors.name));
}

/** A place kept for customers' own parts goes last: the first place offered is always one of the shop's own. */
export const ownPlacesFirst = sql<boolean>`${locations.type} = 'customer'`;

export async function pickLocations(db: DbOrTx, orgId: string) {
  return db.select({ id: locations.id, code: locations.code, name: locations.name, type: locations.type }).from(locations).where(and(eq(locations.orgId, orgId), eq(locations.active, true))).orderBy(ownPlacesFirst, asc(locations.code));
}

export async function pickEmployees(db: DbOrTx, orgId: string) {
  return db.select({ id: employees.id, name: employees.name, badge: employees.badge }).from(employees).where(and(eq(employees.orgId, orgId), eq(employees.active, true))).orderBy(asc(employees.name));
}
