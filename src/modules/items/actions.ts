"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { bomLines, bomRevisions, customers, items, locations, orgs, routingOperations, routings, vendorItems, workCenters, ITEM_TYPES } from "@/lib/db/schema";
import { requireOrg, assertCan, can } from "@/lib/tenancy";
import { audit } from "@/lib/audit";
import { bool, formObject, optNum, optStr, reqStr, typed, withFormErrors } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { refreshStandardCost } from "./service";
import { onHand } from "@/modules/inventory/service";
import { findSimilarItems } from "@/modules/parties/dedupe";

const itemSchema = z.object({
  id: optStr,
  sku: reqStr,
  name: reqStr,
  description: optStr,
  type: z.enum(ITEM_TYPES),
  uom: z.string().trim().min(1).default("ea"),
  purchaseUom: optStr,
  purchaseFactor: optNum,
  standardCost: optNum,
  salesPrice: optNum,
  reorderPoint: optNum,
  reorderQty: optNum,
  leadTimeDays: optNum,
  preferredVendorId: optStr,
  trackLots: bool.optional(),
  trackSerials: bool.optional(),
  ownerCustomerId: optStr,
  revision: optStr,
  drawingNumber: optStr,
  category: optStr,
  barcode: optStr,
  weight: optNum,
  safetyStock: optNum,
  minOrderQty: optNum,
  batchSize: optNum,
  shelfLifeDays: optNum,
  status: z.enum(["active", "obsolete"]).optional(),
});

export async function saveItemAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const raw = formObject(formData);
    const input = itemSchema.parse(raw);
    const db = await getDb();
    if (!input.id && raw.force !== "1") {
      const matches = await findSimilarItems(db, ctx.orgId, { sku: input.sku, name: input.name });
      if (matches.length) {
        return {
          warn: {
            text: "This looks like an item you already have:",
            matches: matches.map((m) => ({ href: `/items/${m.id}`, label: `${m.code} ${m.name}`, detail: m.reason })),
            proceed: `Create ${input.sku} anyway`,
            values: typed(raw),
          },
        };
      }
    }
    // Bought in another unit than it is kept in: the unit, and how many stock units one holds.
    const other = input.purchaseUom && input.purchaseUom.toLowerCase() !== input.uom.toLowerCase() ? input.purchaseUom : null;
    if (other && !(Number(input.purchaseFactor) > 0)) return { error: `Say how many ${input.uom} one ${other} holds.` };
    const factor = other ? Number(input.purchaseFactor) : 1;
    // A part a customer supplies: theirs, so it is a bought-in component with no cost, price, vendor or reorder.
    const ownerCustomerId = input.ownerCustomerId || null;
    if (ownerCustomerId) {
      if (input.type !== "buy") return { error: "A part a customer supplies is a Buy part: it comes in, it is not made here." };
      const [owner] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, ownerCustomerId), eq(customers.orgId, ctx.orgId)));
      if (!owner) return { error: "Customer not found." };
    }
    if (input.trackSerials && input.type !== "make") return { error: "Serial numbers are given to parts made here. Set the type to Make, or leave serial numbers off." };
    if (input.id) {
      const [was] = await db.select({ owner: items.ownerCustomerId, sku: items.sku }).from(items).where(and(eq(items.id, input.id), eq(items.orgId, ctx.orgId)));
      // Stock already here was received one way or the other; it cannot change sides after the fact.
      if (was && (was.owner ?? null) !== ownerCustomerId && Math.abs(await onHand(db, ctx.orgId, input.id)) > 1e-9) {
        return { error: `${was.sku} has stock on the shelf. Whose it is cannot change while it does: use it up or return it first, or keep the other one as a second part.` };
      }
    }
    const values = {
      sku: input.sku,
      name: input.name,
      description: input.description ?? null,
      type: input.type,
      uom: input.uom,
      purchaseUom: other && factor !== 1 ? other : null,
      purchaseFactor: other ? factor : 1,
      standardCost: ownerCustomerId ? 0 : (input.standardCost ?? 0),
      salesPrice: ownerCustomerId ? 0 : (input.salesPrice ?? 0),
      reorderPoint: ownerCustomerId ? 0 : (input.reorderPoint ?? 0),
      reorderQty: ownerCustomerId ? 0 : (input.reorderQty ?? 0),
      leadTimeDays: input.leadTimeDays ?? 0,
      preferredVendorId: ownerCustomerId ? null : input.preferredVendorId || null,
      ownerCustomerId,
      ...(ownerCustomerId ? { avgCost: 0, lastCost: 0 } : {}),
      trackSerials: input.trackSerials ?? false,
      trackLots: input.trackLots ?? false,
      revision: input.revision || "A",
      drawingNumber: input.drawingNumber ?? null,
      category: input.category ?? null,
      barcode: input.barcode ?? null,
      weight: input.weight ?? 0,
      safetyStock: ownerCustomerId ? 0 : (input.safetyStock ?? 0),
      minOrderQty: ownerCustomerId ? 0 : (input.minOrderQty ?? 0),
      batchSize: input.batchSize && input.batchSize > 0 ? input.batchSize : 1,
      shelfLifeDays: input.shelfLifeDays ?? null,
      status: input.status ?? "active",
      updatedAt: new Date(),
    };
    if (input.id) {
      // Vendors' prices for the part are per purchase unit: when that unit changes, they are restated so they still mean the same money.
      // Only while the stock unit stays the same: a part moved to another stock unit is a different measure altogether.
      const [was] = await db.select({ factor: items.purchaseFactor, uom: items.uom }).from(items).where(and(eq(items.id, input.id), eq(items.orgId, ctx.orgId)));
      const ratio = was && was.uom === values.uom ? values.purchaseFactor / (Number(was.factor) || 1) : 1;
      if (was && Math.abs(ratio - 1) > 1e-9) {
        await db
          .update(vendorItems)
          .set({ lastCost: sql`round(${vendorItems.lastCost} * ${ratio}, 4)`, minQty: sql`round(${vendorItems.minQty} / ${ratio}, 4)`, updatedAt: new Date() })
          .where(and(eq(vendorItems.orgId, ctx.orgId), eq(vendorItems.itemId, input.id)));
      }
      await db.update(items).set(values).where(and(eq(items.id, input.id), eq(items.orgId, ctx.orgId)));
      await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "item.update", entityType: "item", entityId: input.id });
      revalidatePath(`/items/${input.id}`);
      redirect(`/items/${input.id}`);
    }
    const [row] = await db.insert(items).values({ orgId: ctx.orgId, ...values }).returning();
    await audit(db, { orgId: ctx.orgId, userId: ctx.userId, action: "item.create", entityType: "item", entityId: row.id });
    redirect(`/items/${row.id}`);
  });
}

async function ensureBomRevision(orgId: string, itemId: string) {
  const db = await getDb();
  const [rev] = await db
    .select()
    .from(bomRevisions)
    .where(and(eq(bomRevisions.orgId, orgId), eq(bomRevisions.itemId, itemId), eq(bomRevisions.status, "active")));
  if (rev) return rev;
  const [draft] = await db
    .select()
    .from(bomRevisions)
    .where(and(eq(bomRevisions.orgId, orgId), eq(bomRevisions.itemId, itemId)));
  if (draft) return draft;
  const [created] = await db.insert(bomRevisions).values({ orgId, itemId, rev: "A", status: "active" }).returning();
  return created;
}

export async function addBomLineAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const input = z
      .object({ itemId: reqStr, componentSku: reqStr, qty: z.coerce.number().positive(), scrapPct: optNum, refDes: optStr, notes: optStr, opSeq: optNum })
      .parse(formObject(formData));
    const db = await getDb();
    const [comp] = await db.select().from(items).where(and(eq(items.orgId, ctx.orgId), eq(items.sku, input.componentSku.trim())));
    if (!comp) return { error: `No item with SKU "${input.componentSku}". Create it first.` };
    if (comp.id === input.itemId) return { error: "An item cannot contain itself." };
    const rev = await ensureBomRevision(ctx.orgId, input.itemId);
    const existing = await db.select().from(bomLines).where(eq(bomLines.bomRevisionId, rev.id));
    await db.insert(bomLines).values({
      orgId: ctx.orgId,
      bomRevisionId: rev.id,
      componentItemId: comp.id,
      qty: input.qty,
      scrapPct: input.scrapPct ?? 0,
      position: (existing.length + 1) * 10,
      refDes: input.refDes ?? null,
      notes: input.notes ?? null,
      opSeq: input.opSeq ?? null,
    });
    await recost(ctx.orgId, input.itemId);
    revalidatePath(`/items/${input.itemId}`);
    return { ok: `${comp.sku} added.` };
  });
}

export async function removeBomLineAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "master.edit");
  const id = String(formData.get("id") ?? "");
  const itemId = String(formData.get("itemId") ?? "");
  const db = await getDb();
  await db.delete(bomLines).where(and(eq(bomLines.id, id), eq(bomLines.orgId, ctx.orgId)));
  await recost(ctx.orgId, itemId);
  revalidatePath(`/items/${itemId}`);
}

export async function newBomRevisionAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "master.edit");
  const itemId = String(formData.get("itemId") ?? "");
  const db = await getDb();
  const current = await ensureBomRevision(ctx.orgId, itemId);
  const lines = await db.select().from(bomLines).where(eq(bomLines.bomRevisionId, current.id));
  const nextRev = String.fromCharCode((current.rev.charCodeAt(0) || 64) + 1);
  const [rev] = await db.insert(bomRevisions).values({ orgId: ctx.orgId, itemId, rev: nextRev, status: "active" }).returning();
  await db.update(bomRevisions).set({ status: "obsolete" }).where(eq(bomRevisions.id, current.id));
  if (lines.length) {
    await db.insert(bomLines).values(lines.map((l) => ({ orgId: ctx.orgId, bomRevisionId: rev.id, componentItemId: l.componentItemId, qty: l.qty, scrapPct: l.scrapPct, position: l.position, notes: l.notes, refDes: l.refDes, opSeq: l.opSeq })));
  }
  await db.update(items).set({ revision: nextRev, updatedAt: new Date() }).where(eq(items.id, itemId));
  revalidatePath(`/items/${itemId}`);
}

async function ensureRouting(orgId: string, itemId: string) {
  const db = await getDb();
  const [r] = await db.select().from(routings).where(and(eq(routings.orgId, orgId), eq(routings.itemId, itemId), eq(routings.status, "active")));
  if (r) return r;
  const [created] = await db.insert(routings).values({ orgId, itemId, rev: "A", status: "active" }).returning();
  return created;
}

export async function addOperationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const input = z
      .object({
        itemId: reqStr,
        name: reqStr,
        workCenterId: optStr,
        setupHours: optNum,
        runMinutesPerUnit: optNum,
        outsideVendorId: optStr,
        outsideCostPerUnit: optNum,
        instructions: optStr,
        backflush: optStr,
      })
      .parse(formObject(formData));
    const db = await getDb();
    const routing = await ensureRouting(ctx.orgId, input.itemId);
    const ops = await db.select().from(routingOperations).where(eq(routingOperations.routingId, routing.id));
    await db.insert(routingOperations).values({
      orgId: ctx.orgId,
      routingId: routing.id,
      seq: (ops.length + 1) * 10,
      name: input.name,
      workCenterId: input.workCenterId || null,
      setupHours: input.setupHours ?? 0,
      runHoursPerUnit: (input.runMinutesPerUnit ?? 0) / 60,
      outsideVendorId: input.outsideVendorId || null,
      outsideCostPerUnit: input.outsideCostPerUnit ?? 0,
      instructions: input.instructions ?? null,
      backflush: !!input.backflush,
    });
    await recost(ctx.orgId, input.itemId);
    revalidatePath(`/items/${input.itemId}`);
    return { ok: "Operation added." };
  });
}

export async function removeOperationAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "master.edit");
  const id = String(formData.get("id") ?? "");
  const itemId = String(formData.get("itemId") ?? "");
  const db = await getDb();
  await db.delete(routingOperations).where(and(eq(routingOperations.id, id), eq(routingOperations.orgId, ctx.orgId)));
  await recost(ctx.orgId, itemId);
  revalidatePath(`/items/${itemId}`);
}

/** Which routing step uses a BOM line; empty means the last step. Drives backflush. */
export async function setBomLineStepAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "master.edit");
  const id = String(formData.get("id") ?? "");
  const itemId = String(formData.get("itemId") ?? "");
  const raw = String(formData.get("opSeq") ?? "");
  const opSeq = raw === "" ? null : Number(raw);
  const db = await getDb();
  await db.update(bomLines).set({ opSeq: Number.isFinite(opSeq) ? opSeq : null, updatedAt: new Date() }).where(and(eq(bomLines.id, id), eq(bomLines.orgId, ctx.orgId)));
  revalidatePath(`/items/${itemId}`);
}

/** Issue a step's materials automatically when it reports finished quantities. */
export async function setBackflushAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "master.edit");
  const id = String(formData.get("id") ?? "");
  const itemId = String(formData.get("itemId") ?? "");
  const on = formData.get("backflush") === "on";
  const db = await getDb();
  await db.update(routingOperations).set({ backflush: on, updatedAt: new Date() }).where(and(eq(routingOperations.id, id), eq(routingOperations.orgId, ctx.orgId)));
  revalidatePath(`/items/${itemId}`);
}

export async function recostItemAction(formData: FormData) {
  const ctx = await requireOrg();
  // A plain button with no message area: without the right (or in a read-only company) it does nothing.
  if (ctx.locked || !can(ctx.role, "master.edit")) return;
  const itemId = String(formData.get("itemId") ?? "");
  await recost(ctx.orgId, itemId);
  revalidatePath(`/items/${itemId}`);
}

async function recost(orgId: string, itemId: string) {
  const db = await getDb();
  const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
  try {
    await refreshStandardCost(db, orgId, itemId, { overheadPct: org?.settings.overheadPct ?? 0 });
  } catch {
    // A loop or missing item: leave the stored cost as is.
  }
}

export async function saveWorkCenterAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const input = z
      .object({ id: optStr, code: reqStr, name: reqStr, hourlyRate: optNum, capacityHoursPerDay: optNum, active: bool.optional() })
      .parse(formObject(formData));
    const db = await getDb();
    const values = { code: input.code, name: input.name, hourlyRate: input.hourlyRate ?? 0, capacityHoursPerDay: input.capacityHoursPerDay ?? 8, active: input.active ?? true, updatedAt: new Date() };
    if (input.id) await db.update(workCenters).set(values).where(and(eq(workCenters.id, input.id), eq(workCenters.orgId, ctx.orgId)));
    // An existing code updates that work center.
    else await db.insert(workCenters).values({ orgId: ctx.orgId, ...values }).onConflictDoUpdate({ target: [workCenters.orgId, workCenters.code], set: values });
    revalidatePath("/items/work-centers");
    return { ok: "Saved." };
  });
}

export async function saveLocationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "master.edit");
    const input = z
      .object({ id: optStr, code: reqStr, name: reqStr, type: z.enum(["stock", "wip", "staging", "shipping", "quarantine", "customer"]).default("stock"), active: bool.optional() })
      .parse(formObject(formData));
    const db = await getDb();
    const values = { code: input.code, name: input.name, type: input.type, active: input.active ?? true, updatedAt: new Date() };
    if (input.id) await db.update(locations).set(values).where(and(eq(locations.id, input.id), eq(locations.orgId, ctx.orgId)));
    else await db.insert(locations).values({ orgId: ctx.orgId, ...values });
    revalidatePath("/items/locations");
    return { ok: "Saved." };
  });
}
