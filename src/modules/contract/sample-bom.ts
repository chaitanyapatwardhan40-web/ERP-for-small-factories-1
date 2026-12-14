import { and, asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { bomLines, bomRevisions, customerParts, customers, items } from "@/lib/db/schema";
import type { Sheet } from "@/modules/importer/parse";
import { activeBom } from "@/modules/items/service";
import { nextRev } from "./bom-import";

/**
 * A sample of the sheet a customer would send for a part's next revision, for
 * trying the import with no file to hand. It is the revision in force written
 * in the customer's part numbers, with three changes to find: one quantity up
 * by two, one line gone, and a new label the customer supplies.
 */
export async function sampleBomSheet(db: DbOrTx, orgId: string, itemId: string, customerId: string | null): Promise<{ sheet: Sheet; filename: string }> {
  const [parent] = await db.select({ sku: items.sku, name: items.name }).from(items).where(and(eq(items.id, itemId), eq(items.orgId, orgId)));
  const bom = await activeBom(db, orgId, itemId);
  const [lines, theirs, revs, cust] = await Promise.all([
    bom
      ? db
          .select({ itemId: bomLines.componentItemId, sku: items.sku, name: items.name, qty: bomLines.qty, refDes: bomLines.refDes, owner: items.ownerCustomerId })
          .from(bomLines)
          .innerJoin(items, eq(items.id, bomLines.componentItemId))
          .where(eq(bomLines.bomRevisionId, bom.id))
          .orderBy(asc(bomLines.position))
      : Promise.resolve([]),
    customerId ? db.select({ itemId: customerParts.itemId, partNumber: customerParts.partNumber }).from(customerParts).where(and(eq(customerParts.orgId, orgId), eq(customerParts.customerId, customerId))) : Promise.resolve([]),
    db.select({ rev: bomRevisions.rev }).from(bomRevisions).where(and(eq(bomRevisions.orgId, orgId), eq(bomRevisions.itemId, itemId))),
    customerId ? db.select({ name: customers.name }).from(customers).where(and(eq(customers.id, customerId), eq(customers.orgId, orgId))).then((r) => r[0] ?? null) : Promise.resolve(null),
  ]);
  const rev = nextRev(revs.map((r) => r.rev));
  const own = lines.filter((l) => !l.owner);
  // The quantity that goes up: the bought part used most. The line that goes: the last bought part, when enough are left.
  const up = [...own].sort((a, b) => Number(b.qty) - Number(a.qty))[0];
  const gone = lines.length > 3 ? [...own].reverse().find((l) => l.itemId !== up?.itemId) : undefined;
  const supplier = (owner: string | null) => (owner ? (cust?.name ?? "Customer") : "Buy");
  const rows = lines
    .filter((l) => l.itemId !== gone?.itemId)
    .map((l) => ({
      "Part Number": theirs.find((t) => t.itemId === l.itemId)?.partNumber ?? l.sku,
      Description: l.name,
      Qty: String(l.itemId === up?.itemId ? Number(l.qty) + 2 : Number(l.qty)),
      "Ref Des": l.refDes ?? "",
      "Supplied By": supplier(l.owner),
      Rev: rev,
    }));
  rows.push({ "Part Number": `${parent?.sku ?? "PART"}-LBL`, Description: `Label, ${parent?.name ?? "assembly"}`, Qty: "1", "Ref Des": "", "Supplied By": cust ? cust.name : "Buy", Rev: rev });
  const filename = `${parent?.sku ?? "part"} BOM rev ${rev} (sample).csv`;
  return { sheet: { name: filename, headers: ["Part Number", "Description", "Qty", "Ref Des", "Supplied By", "Rev"], rows }, filename };
}
