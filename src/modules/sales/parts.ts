import { and, eq, ilike, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { attachments, bomLines, bomRevisions, items, orgs, quoteLines, routingOperations, routings } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { round4 } from "@/lib/money";
import { hasEstimate, perPart, runHours, type EstimateMaterial } from "@/lib/estimate";
import { refreshStandardCost } from "@/modules/items/service";
import { buyUnit } from "@/lib/units";
import { SalesError } from "./errors";

type Actor = { orgId: string; userId: string };
type QuoteLine = typeof quoteLines.$inferSelect;

/** A code made from words: "6061 plate 0.5 in" → "6061-PLATE-0-5-IN". */
export function codeFrom(words: string, prefix = ""): string {
  const body = words
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28)
    .replace(/-+$/, "");
  return `${prefix}${body || "ITEM"}`;
}

/** A SKU nobody has yet: the code, else the code with -2, -3… */
async function freeSku(db: DbOrTx, orgId: string, code: string): Promise<string> {
  const taken = new Set((await db.select({ sku: items.sku }).from(items).where(and(eq(items.orgId, orgId), ilike(items.sku, `${code}%`)))).map((r) => r.sku.toUpperCase()));
  if (!taken.has(code.toUpperCase())) return code;
  for (let n = 2; ; n++) if (!taken.has(`${code}-${n}`.toUpperCase())) return `${code}-${n}`;
}

/** The item a part number already names, if any (part numbers are matched without regard to case). */
export async function itemWithSku(db: DbOrTx, orgId: string, sku: string) {
  const [it] = await db.select({ id: items.id, sku: items.sku, name: items.name }).from(items).where(and(eq(items.orgId, orgId), sql`upper(${items.sku}) = upper(${sku.trim()})`));
  return it ?? null;
}

/**
 * Stock typed into an estimate that is not in Items yet becomes a bought item at the cost typed;
 * stock of the same name made by an earlier quote is used again rather than added twice.
 */
async function newStockItem(db: DbOrTx, actor: Actor, m: EstimateMaterial): Promise<string> {
  const [had] = await db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.orgId, actor.orgId), eq(items.type, "buy"), sql`lower(${items.name}) = lower(${m.description.trim()})`))
    .limit(1);
  if (had) return had.id;
  const sku = await freeSku(db, actor.orgId, codeFrom(m.description));
  const [it] = await db
    .insert(items)
    .values({ orgId: actor.orgId, sku, name: m.description, type: "buy", uom: m.uom || "ea", standardCost: round4(m.unitCost), lastCost: round4(m.unitCost) })
    .returning({ id: items.id });
  await audit(db, { ...actor, action: "item.create", entityType: "item", entityId: it.id, data: { from: "quote estimate" } });
  return it.id;
}

/**
 * A won quote line for a part not in Items yet becomes the part: its number and
 * revision from the line, its BOM from the estimate's material (new stock added
 * as bought items), its routing from the estimate's steps, run in batches of
 * the quantity won, at the price quoted. Returns the new item's id.
 */
export async function makePartFromLine(db: DbOrTx, actor: Actor, line: QuoteLine): Promise<string> {
  const sku = (line.partNo ?? "").trim();
  if (!sku) throw new SalesError(`Line ${line.lineNo} (${line.description}) has no part number. Give it one, or pick the item.`);
  const taken = await itemWithSku(db, actor.orgId, sku);
  if (taken) throw new SalesError(`${taken.sku} is already in Items (${taken.name}). Pick it on line ${line.lineNo}, or change the part number.`);
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const overheadPct = Number(org?.settings.overheadPct ?? 0);
  const revision = (line.revision ?? "").trim() || "A";
  const [part] = await db
    .insert(items)
    .values({
      orgId: actor.orgId,
      sku,
      name: line.description,
      type: "make",
      uom: "ea",
      revision,
      drawingNumber: sku,
      salesPrice: Number(line.unitPrice),
      batchSize: Number(line.qty) > 0 ? Number(line.qty) : 1,
      leadTimeDays: line.leadTimeDays,
    })
    .returning({ id: items.id });
  const e = line.estimate;
  if (hasEstimate(e)) {
    if (e.material.length) {
      const [rev] = await db.insert(bomRevisions).values({ orgId: actor.orgId, itemId: part.id, rev: "A", status: "active" }).returning({ id: bomRevisions.id });
      const known = e.material.map((m) => m.itemId).filter((x): x is string => !!x);
      const onFile = known.length ? await db.select({ id: items.id, uom: items.uom, purchaseUom: items.purchaseUom, purchaseFactor: items.purchaseFactor }).from(items).where(and(eq(items.orgId, actor.orgId), inArray(items.id, known))) : [];
      const still = new Set(onFile.map((r) => r.id));
      const rows = [];
      for (const [i, m] of e.material.entries()) {
        const componentItemId = m.itemId && still.has(m.itemId) ? m.itemId : await newStockItem(db, actor, m);
        // "From one" is from one piece as bought: say which, when the stock is kept in another unit.
        const stock = onFile.find((r) => r.id === m.itemId);
        const piece = stock && buyUnit(stock).converts ? `a ${buyUnit(stock).uom}` : "one";
        rows.push({ orgId: actor.orgId, bomRevisionId: rev.id, componentItemId, qty: perPart(m), position: (i + 1) * 10, notes: m.fromOne ? `${m.fromOne} parts from ${piece}` : null });
      }
      await db.insert(bomLines).values(rows);
    }
    if (e.steps.length) {
      const [rt] = await db.insert(routings).values({ orgId: actor.orgId, itemId: part.id, rev: "A", status: "active" }).returning({ id: routings.id });
      await db.insert(routingOperations).values(
        e.steps.map((s, i) => ({
          orgId: actor.orgId,
          routingId: rt.id,
          seq: (i + 1) * 10,
          name: s.name,
          workCenterId: s.workCenterId,
          setupHours: round4(s.setupHours),
          runHoursPerUnit: runHours(s.runMinutes),
          outsideVendorId: s.vendorId,
          outsideCostPerUnit: round4(s.outsideCost),
        })),
      );
    }
  }
  await refreshStandardCost(db, actor.orgId, part.id, { overheadPct });
  await audit(db, { ...actor, action: "item.create", entityType: "item", entityId: part.id, data: { fromQuote: line.quoteId, lineNo: line.lineNo } });
  return part.id;
}

/**
 * A charge on a won quote (tooling, a first article, freight) with no part
 * number: the service item of that name, made the first time it is won.
 */
export async function chargeItemFor(db: DbOrTx, actor: Actor, line: QuoteLine): Promise<string> {
  const name = line.description.trim();
  const [had] = await db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.orgId, actor.orgId), eq(items.type, "service"), sql`lower(${items.name}) = lower(${name})`))
    .limit(1);
  if (had) return had.id;
  const sku = await freeSku(db, actor.orgId, codeFrom(name, "SVC-"));
  const [it] = await db.insert(items).values({ orgId: actor.orgId, sku, name, type: "service", uom: "ea", salesPrice: Number(line.unitPrice) }).returning({ id: items.id });
  await audit(db, { ...actor, action: "item.create", entityType: "item", entityId: it.id, data: { fromQuote: line.quoteId, lineNo: line.lineNo } });
  return it.id;
}

/** Drawings attached to a won quote's lines go to the parts: the newest revision of a file is the current one. */
export async function copyLineDrawings(db: DbOrTx, orgId: string, lineToItem: Map<string, string>) {
  const ids = [...lineToItem.keys()];
  if (!ids.length) return 0;
  const files = await db
    .select()
    .from(attachments)
    .where(and(eq(attachments.orgId, orgId), eq(attachments.entityType, "quote-line"), inArray(attachments.entityId, ids), eq(attachments.current, true)));
  for (const f of files) {
    const itemId = lineToItem.get(f.entityId)!;
    await db
      .update(attachments)
      .set({ current: false })
      .where(and(eq(attachments.orgId, orgId), eq(attachments.entityType, "item"), eq(attachments.entityId, itemId), eq(attachments.filename, f.filename)));
    await db.insert(attachments).values({
      orgId,
      entityType: "item",
      entityId: itemId,
      filename: f.filename,
      mime: f.mime,
      size: f.size,
      storageKey: f.storageKey,
      revision: f.revision,
      kind: f.kind,
      note: f.note,
      uploadedBy: f.uploadedBy,
    });
  }
  return files.length;
}
