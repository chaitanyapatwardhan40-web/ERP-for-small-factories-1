import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { dailySaleLines, dailySales, items, locations, orgs } from "@/lib/db/schema";
import { nextNumber } from "@/lib/numbering";
import { audit } from "@/lib/audit";
import { addDays, round4, today } from "@/lib/money";
import { postEvent, reverseSource } from "@/modules/books/service";
import { moveStock } from "@/modules/inventory/service";
import { explodeForWorkOrder } from "@/modules/items/service";

export class RetailError extends Error {}
type Actor = { orgId: string; userId: string };
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type SaleLineInput = { itemId?: string | null; description?: string | null; qty: number; unitPrice?: number | null };

/** What can be rung up: active items with a selling price. */
export async function menuItems(db: DbOrTx, orgId: string) {
  return db
    .select({ id: items.id, sku: items.sku, name: items.name, type: items.type, salesPrice: items.salesPrice, category: items.category, avgCost: items.avgCost, standardCost: items.standardCost })
    .from(items)
    .where(and(eq(items.orgId, orgId), eq(items.status, "active"), sql`${items.salesPrice} > 0`, inArray(items.type, ["make", "buy", "service"])))
    .orderBy(asc(items.category), asc(items.name));
}

/**
 * A day's sales, entered once from the till's end-of-day summary. Posting it
 * books revenue, tax and the money taken, and uses up the stock behind what
 * was sold: a recipe item consumes its ingredients, a bought-in item itself.
 */
export async function recordDailySale(
  db: DbOrTx,
  actor: Actor,
  input: {
    saleDate?: string;
    lines: SaleLineInput[];
    cash?: number | null;
    card?: number | null;
    other?: number | null;
    taxRatePct?: number | null;
    notes?: string | null;
    locationId?: string | null;
    /** Sales entered as tax-inclusive totals from the till. */
    post?: boolean;
  },
) {
  const lines = input.lines.filter((l) => Number(l.qty) > 0);
  if (!lines.length) throw new RetailError("Enter at least one item sold");
  const saleDate = input.saleDate ?? today();
  const ids = lines.map((l) => l.itemId).filter((x): x is string => !!x);
  const catalog = ids.length ? await db.select().from(items).where(and(eq(items.orgId, actor.orgId), inArray(items.id, ids))) : [];
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const taxRate = Number(input.taxRatePct ?? org?.settings.defaultTaxRatePct ?? 0);
  const resolved = lines.map((l, i) => {
    const it = l.itemId ? catalog.find((c) => c.id === l.itemId) : undefined;
    if (l.itemId && !it) throw new RetailError(`Line ${i + 1}: item not found`);
    const unitPrice = round4(Number(l.unitPrice ?? it?.salesPrice ?? 0));
    const qty = round4(Number(l.qty));
    return { itemId: it?.id ?? null, description: (l.description ?? it?.name ?? "").trim() || "Sale", qty, unitPrice, amount: round2(qty * unitPrice) };
  });
  const subtotal = round2(resolved.reduce((s, l) => s + l.amount, 0));
  const tax = round2((subtotal * taxRate) / 100);
  const total = round2(subtotal + tax);
  const tendered = [input.cash, input.card, input.other].some((v) => v != null && Number(v) !== 0);
  const cash = tendered ? round2(Number(input.cash ?? 0)) : total;
  const card = tendered ? round2(Number(input.card ?? 0)) : 0;
  const other = tendered ? round2(Number(input.other ?? 0)) : 0;
  const number = await nextNumber(db, actor.orgId, "sale");
  const [sale] = await db
    .insert(dailySales)
    .values({ orgId: actor.orgId, number, saleDate, status: "draft", subtotal, taxRatePct: taxRate, tax, total, cash, card, other, cashVariance: round2(cash + card + other - total), notes: input.notes ?? null })
    .returning();
  let n = 1;
  for (const l of resolved) await db.insert(dailySaleLines).values({ orgId: actor.orgId, saleId: sale.id, lineNo: n++, ...l });
  await audit(db, { ...actor, action: "sale.create", entityType: "daily_sale", entityId: sale.id, data: { number, total } });
  if (input.post ?? true) return postDailySale(db, actor, sale.id, input.locationId ?? null);
  return sale;
}

async function stockLocation(db: DbOrTx, orgId: string, locationId: string | null) {
  if (locationId) return locationId;
  const locs = await db.select().from(locations).where(and(eq(locations.orgId, orgId), eq(locations.active, true))).orderBy(asc(locations.code));
  const main = locs.find((l) => l.code === "MAIN") ?? locs.find((l) => l.type === "stock") ?? locs[0];
  if (!main) throw new RetailError("No stock location to sell from");
  return main.id;
}

export async function postDailySale(db: DbOrTx, actor: Actor, saleId: string, locationId: string | null = null) {
  const [sale] = await db.select().from(dailySales).where(and(eq(dailySales.id, saleId), eq(dailySales.orgId, actor.orgId)));
  if (!sale) throw new RetailError("Sale not found");
  if (sale.status !== "draft") throw new RetailError(`${sale.number} is already ${sale.status}`);
  const loc = await stockLocation(db, actor.orgId, locationId);
  const lines = await db.select().from(dailySaleLines).where(eq(dailySaleLines.saleId, sale.id)).orderBy(asc(dailySaleLines.lineNo));
  const ids = lines.map((l) => l.itemId).filter((x): x is string => !!x);
  const catalog = ids.length ? await db.select().from(items).where(inArray(items.id, ids)) : [];
  // What the day used up, added across every line: one stock movement per ingredient or product.
  const used = new Map<string, number>();
  const perLine: { lineId: string; parts: { itemId: string; qty: number }[] }[] = [];
  for (const l of lines) {
    const it = catalog.find((c) => c.id === l.itemId);
    if (!it || it.type === "service") continue;
    // A recipe uses up its ingredients; anything else leaves the shelf as itself.
    const recipe = it.type === "make" ? await explodeForWorkOrder(db, actor.orgId, it.id, Number(l.qty)) : [];
    const parts = (recipe.length ? recipe.map((p) => ({ itemId: p.itemId, qty: p.qty })) : [{ itemId: it.id, qty: Number(l.qty) }]).filter((p) => p.qty > 0);
    perLine.push({ lineId: l.id, parts });
    for (const p of parts) used.set(p.itemId, round4((used.get(p.itemId) ?? 0) + p.qty));
  }
  const usedIds = [...used.keys()];
  const costRows = usedIds.length ? await db.select({ id: items.id, avgCost: items.avgCost, standardCost: items.standardCost }).from(items).where(inArray(items.id, usedIds)) : [];
  const unitCost = new Map(costRows.map((r) => [r.id, Number(r.avgCost) || Number(r.standardCost) || 0]));
  for (const pl of perLine) {
    const lineCost = round4(pl.parts.reduce((sum, p) => sum + p.qty * (unitCost.get(p.itemId) ?? 0), 0));
    await db.update(dailySaleLines).set({ cost: lineCost, updatedAt: new Date() }).where(eq(dailySaleLines.id, pl.lineId));
  }
  let cogs = 0;
  for (const [itemId, qty] of used) {
    const r = await moveStock(db, {
      orgId: actor.orgId,
      userId: actor.userId,
      itemId,
      locationId: loc,
      qty: -qty,
      type: "ship",
      unitCost: unitCost.get(itemId),
      refType: "daily_sale",
      refId: sale.id,
      memo: `${sale.number} counter sales`,
      date: sale.saleDate,
      glEvent: null,
      // A counter sells first and counts later; a shortfall shows as negative stock to be counted.
      allowNegative: true,
    });
    cogs += r.value;
  }
  cogs = round4(cogs);
  if (cogs > 0) await postEvent(db, { orgId: actor.orgId, event: "retail.cogs", amount: cogs, date: sale.saleDate, memo: `${sale.number} stock used`, sourceType: "daily_sale", sourceId: sale.id });
  const memo = `${sale.number} sales`;
  await postEvent(db, { orgId: actor.orgId, event: "retail.sale", amount: Number(sale.subtotal), date: sale.saleDate, memo, sourceType: "daily_sale", sourceId: sale.id });
  if (Number(sale.tax) > 0) await postEvent(db, { orgId: actor.orgId, event: "retail.tax", amount: Number(sale.tax), date: sale.saleDate, memo: `${sale.number} sales tax`, sourceType: "daily_sale", sourceId: sale.id });
  const variance = Number(sale.cashVariance);
  if (variance < 0) await postEvent(db, { orgId: actor.orgId, event: "retail.cash_short", amount: -variance, date: sale.saleDate, memo: `${sale.number} till short`, sourceType: "daily_sale", sourceId: sale.id });
  if (variance > 0) await postEvent(db, { orgId: actor.orgId, event: "retail.cash_over", amount: variance, date: sale.saleDate, memo: `${sale.number} till over`, sourceType: "daily_sale", sourceId: sale.id });
  const [posted] = await db
    .update(dailySales)
    .set({ status: "posted", cogs, postedAt: new Date(), updatedAt: new Date() })
    .where(eq(dailySales.id, sale.id))
    .returning();
  await audit(db, { ...actor, action: "sale.post", entityType: "daily_sale", entityId: sale.id });
  return posted;
}

/** Undo a posted day: the ledger entries are reversed and the stock goes back at the cost it left at. */
export async function voidDailySale(db: DbOrTx, actor: Actor, saleId: string, reason: string) {
  const [sale] = await db.select().from(dailySales).where(and(eq(dailySales.id, saleId), eq(dailySales.orgId, actor.orgId)));
  if (!sale) throw new RetailError("Sale not found");
  if (sale.status === "void") return sale;
  if (sale.status === "posted") {
    const { inventoryTransactions } = await import("@/lib/db/schema");
    const moved = await db.select().from(inventoryTransactions).where(and(eq(inventoryTransactions.orgId, actor.orgId), eq(inventoryTransactions.refType, "daily_sale"), eq(inventoryTransactions.refId, sale.id)));
    await reverseSource(db, actor, "daily_sale", sale.id, `Void ${sale.number}: ${reason}`);
    for (const t of moved) {
      await moveStock(db, { orgId: actor.orgId, userId: actor.userId, itemId: t.itemId, locationId: t.locationId, qty: -Number(t.qty), type: "return", unitCost: Number(t.unitCost), refType: "daily_sale_void", refId: sale.id, memo: `Void ${sale.number}`, glEvent: null });
    }
  }
  const [v] = await db
    .update(dailySales)
    .set({ status: "void", notes: [sale.notes, `Void: ${reason}`].filter(Boolean).join("\n"), updatedAt: new Date() })
    .where(eq(dailySales.id, sale.id))
    .returning();
  await audit(db, { ...actor, action: "sale.void", entityType: "daily_sale", entityId: sale.id, data: { reason } });
  return v;
}

export async function listDailySales(db: DbOrTx, orgId: string, filter: { from?: string; to?: string } = {}) {
  const conds = [eq(dailySales.orgId, orgId)];
  if (filter.from) conds.push(gte(dailySales.saleDate, filter.from));
  if (filter.to) conds.push(lte(dailySales.saleDate, filter.to));
  return db.select().from(dailySales).where(and(...conds)).orderBy(desc(dailySales.saleDate), desc(dailySales.createdAt)).limit(120);
}

/** Revenue, margin and best sellers over a window, for Today and the sales list. */
export async function retailSummary(db: DbOrTx, orgId: string, days = 7, asOf: string = today()) {
  const from = addDays(asOf, -(days - 1));
  const [tot] = await db
    .select({
      revenue: sql<number>`coalesce(sum(${dailySales.subtotal}), 0)`.mapWith(Number),
      cogs: sql<number>`coalesce(sum(${dailySales.cogs}), 0)`.mapWith(Number),
      days: sql<number>`count(distinct ${dailySales.saleDate})`.mapWith(Number),
    })
    .from(dailySales)
    .where(and(eq(dailySales.orgId, orgId), eq(dailySales.status, "posted"), gte(dailySales.saleDate, from), lte(dailySales.saleDate, asOf)));
  const byDay = await db
    .select({ date: dailySales.saleDate, revenue: sql<number>`sum(${dailySales.subtotal})`.mapWith(Number) })
    .from(dailySales)
    .where(and(eq(dailySales.orgId, orgId), eq(dailySales.status, "posted"), gte(dailySales.saleDate, from), lte(dailySales.saleDate, asOf)))
    .groupBy(dailySales.saleDate)
    .orderBy(asc(dailySales.saleDate));
  const top = await db
    .select({
      itemId: dailySaleLines.itemId,
      description: sql<string>`max(${dailySaleLines.description})`,
      qty: sql<number>`sum(${dailySaleLines.qty})`.mapWith(Number),
      amount: sql<number>`sum(${dailySaleLines.amount})`.mapWith(Number),
      cost: sql<number>`sum(${dailySaleLines.cost})`.mapWith(Number),
    })
    .from(dailySaleLines)
    .innerJoin(dailySales, eq(dailySales.id, dailySaleLines.saleId))
    .where(and(eq(dailySales.orgId, orgId), eq(dailySales.status, "posted"), gte(dailySales.saleDate, from), lte(dailySales.saleDate, asOf)))
    .groupBy(dailySaleLines.itemId)
    .orderBy(sql`sum(${dailySaleLines.amount}) desc`)
    .limit(8);
  const revenue = tot?.revenue ?? 0;
  const cogs = tot?.cogs ?? 0;
  const [last] = await db
    .select()
    .from(dailySales)
    .where(and(eq(dailySales.orgId, orgId), eq(dailySales.status, "posted")))
    .orderBy(desc(dailySales.saleDate))
    .limit(1);
  return {
    from,
    to: asOf,
    revenue: round2(revenue),
    cogs: round2(cogs),
    marginPct: revenue > 0 ? round2(((revenue - cogs) / revenue) * 100) : null,
    daysWithSales: tot?.days ?? 0,
    avgPerDay: tot?.days ? round2(revenue / tot.days) : 0,
    byDay,
    top,
    last,
  };
}
