import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, inventoryTransactions, items, orgs, projects, quoteLines, salesOrderLines, salesOrders, shipments, timeEntries, workOrderOperations, workOrders } from "@/lib/db/schema";
import { fmtMoney, fmtQty, round2 } from "@/lib/money";
import { rollUpCost, type CostBreakdown } from "@/modules/items/service";
import { projectSummary } from "@/modules/projects/service";

/**
 * Did we make money: price against estimated and actual cost on a work order,
 * a sales order and a project, with the difference said in one line.
 */
export type CostSet = CostBreakdown;

export type Margin = {
  price: number;
  estimate: CostSet;
  /** What it really cost; null until something is shipped, completed or logged. */
  actual: CostSet | null;
  /** The cost the margin uses: actual where known, estimate otherwise. */
  cost: number;
  margin: number;
  marginPct: number | null;
  estimatedMarginPct: number | null;
  /** actual − estimate per part, when actual is known. */
  variance: CostSet | null;
  /** The variance in one line. */
  explain: string;
};

const zero: CostSet = {
  material: 0,
  labor: 0,
  outside: 0,
  overhead: 0,
  total: 0,
};
const add = (a: CostSet, b: CostSet, k = 1): CostSet => ({
  material: round2(a.material + b.material * k),
  labor: round2(a.labor + b.labor * k),
  outside: round2(a.outside + b.outside * k),
  overhead: round2(a.overhead + b.overhead * k),
  total: round2(a.total + b.total * k),
});
const scale = (a: CostSet, k: number): CostSet => add(zero, a, k);
const diff = (actual: CostSet, estimate: CostSet): CostSet => ({
  material: round2(actual.material - estimate.material),
  labor: round2(actual.labor - estimate.labor),
  outside: round2(actual.outside - estimate.outside),
  overhead: round2(actual.overhead - estimate.overhead),
  total: round2(actual.total - estimate.total),
});

function finish(price: number, estimate: CostSet, actual: CostSet | null, explain: string): Margin {
  const cost = actual ? actual.total : estimate.total;
  const margin = round2(price - cost);
  return {
    price: round2(price),
    estimate,
    actual,
    cost: round2(cost),
    margin,
    marginPct: price > 0 ? round2((margin / price) * 100) : null,
    estimatedMarginPct: price > 0 ? round2(((price - estimate.total) / price) * 100) : null,
    variance: actual ? diff(actual, estimate) : null,
    explain,
  };
}

/** "labour $120 over (14.5 h against 12 planned), material $40 under" from the parts that moved. */
function explainParts(v: CostSet, detail: Partial<Record<keyof CostSet, string>> = {}): string {
  const names: [keyof CostSet, string][] = [
    ["material", "material"],
    ["labor", "labour"],
    ["outside", "outside work"],
    ["overhead", "overhead"],
  ];
  const parts = names
    .filter(([k]) => Math.abs(v[k]) >= 0.5)
    .sort((a, b) => Math.abs(v[b[0]]) - Math.abs(v[a[0]]))
    .map(([k, name]) => `${name} ${fmtMoney(Math.abs(v[k]))} ${v[k] > 0 ? "over" : "under"}${detail[k] ? ` (${detail[k]})` : ""}`);
  return parts.join(", ");
}

async function overheadPct(db: DbOrTx, orgId: string) {
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  return org?.settings.overheadPct ?? 0;
}

/** A work order: the order line's price against the item's standard cost build-up and the cost it accumulated. */
export async function workOrderMargin(
  db: DbOrTx,
  orgId: string,
  workOrderId: string,
): Promise<
  Margin & {
    number: string;
    qty: number;
    unitActual: number | null;
    unitEstimate: number;
  }
> {
  const [wo] = await db
    .select()
    .from(workOrders)
    .where(and(eq(workOrders.id, workOrderId), eq(workOrders.orgId, orgId)));
  if (!wo) throw new Error("Work order not found");
  const [item] = await db.select().from(items).where(eq(items.id, wo.itemId));
  const qty = Number(wo.qty);
  // The job's own run: one setup shared by its quantity.
  const unit = await rollUpCost(db, orgId, wo.itemId, { overheadPct: await overheadPct(db, orgId) }, Math.max(1, qty));
  const estimate = scale(unit, qty);
  let price = Number(item?.salesPrice ?? 0) * qty;
  if (wo.salesOrderLineId) {
    const [line] = await db.select().from(salesOrderLines).where(eq(salesOrderLines.id, wo.salesOrderLineId));
    if (line) price = Number(line.unitPrice) * (1 - Number(line.discountPct) / 100) * qty;
  }
  const started = wo.status !== "planned";
  const actual: CostSet | null = started
    ? {
        material: round2(Number(wo.materialCost)),
        labor: round2(Number(wo.laborCost)),
        outside: round2(Number(wo.outsideCost)),
        overhead: round2(Number(wo.overheadCost)),
        total: round2(Number(wo.materialCost) + Number(wo.laborCost) + Number(wo.outsideCost) + Number(wo.overheadCost)),
      }
    : null;
  const done = wo.status === "complete" || wo.status === "closed";
  let explain: string;
  if (!actual) explain = `Not started: ${fmtMoney(estimate.total)} estimated for ${fmtQty(qty)}, ${fmtMoney(unit.total)} each.`;
  else {
    const ops = await db
      .select({
        planned: sql<number>`coalesce(sum(${workOrderOperations.plannedSetupHours} + ${workOrderOperations.plannedRunHours}), 0)`.mapWith(Number),
        actual: sql<number>`coalesce(sum(${workOrderOperations.actualHours}), 0)`.mapWith(Number),
      })
      .from(workOrderOperations)
      .where(eq(workOrderOperations.workOrderId, wo.id));
    const hours = ops[0];
    const v = diff(actual, estimate);
    const parts = explainParts(v, {
      labor: hours && (hours.planned || hours.actual) ? `${fmtQty(hours.actual)} h against ${fmtQty(hours.planned)} planned` : undefined,
    });
    const unitActual = Number(wo.qtyComplete) > 0 ? round2(actual.total / Number(wo.qtyComplete)) : null;
    explain = done
      ? `${unitActual !== null ? `${fmtMoney(unitActual)} each against ${fmtMoney(unit.total)} estimated` : `${fmtMoney(actual.total)} against ${fmtMoney(estimate.total)} estimated`}${parts ? `: ${parts}` : ": on the estimate"}.`
      : `${fmtMoney(actual.total)} so far against ${fmtMoney(estimate.total)} estimated${parts ? `: ${parts}` : ""}.`;
  }
  // Until the job is done the margin stands on the estimate; the cost so far still shows.
  const m = finish(price, estimate, done ? actual : null, explain);
  return {
    ...m,
    actual,
    variance: actual ? diff(actual, estimate) : null,
    number: wo.number,
    qty,
    unitActual: done && actual && Number(wo.qtyComplete) > 0 ? round2(actual.total / Number(wo.qtyComplete)) : null,
    unitEstimate: unit.total,
  };
}

export type OrderLineMargin = {
  lineId: string;
  sku: string;
  description: string;
  qty: number;
  shipped: number;
  unitPrice: number;
  price: number;
  unitEstimate: number;
  unitActual: number | null;
  estimate: number;
  actual: number | null;
};

/**
 * A sales order: each line's price against its estimated cost (the quote's
 * cost build-up when it came from one, else the item's standard cost) and
 * the cost of what actually shipped (the work orders' actual cost for things
 * made for it, the average cost at shipping for things from the shelf).
 */
export async function orderMargin(db: DbOrTx, orgId: string, orderId: string): Promise<Margin & { number: string; lines: OrderLineMargin[]; shippedPct: number }> {
  const [order] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.id, orderId), eq(salesOrders.orgId, orgId)));
  if (!order) throw new Error("Order not found");
  const lines = await db
    .select({ l: salesOrderLines, sku: items.sku, type: items.type })
    .from(salesOrderLines)
    .innerJoin(items, eq(items.id, salesOrderLines.itemId))
    .where(eq(salesOrderLines.orderId, orderId))
    .orderBy(asc(salesOrderLines.lineNo));
  const pct = await overheadPct(db, orgId);
  const quoted = order.quoteId ? await db.select().from(quoteLines).where(eq(quoteLines.quoteId, order.quoteId)) : [];
  const wos = await db
    .select()
    .from(workOrders)
    .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.salesOrderLineId, lines.map((x) => x.l.id).concat("00000000-0000-0000-0000-000000000000"))));
  const shipIds = (
    await db
      .select({ id: shipments.id })
      .from(shipments)
      .where(and(eq(shipments.orgId, orgId), eq(shipments.orderId, orderId), eq(shipments.status, "shipped")))
  ).map((s) => s.id);
  const shippedCost = shipIds.length
    ? await db
        .select({
          itemId: inventoryTransactions.itemId,
          qty: sql<number>`coalesce(sum(-${inventoryTransactions.qty}), 0)`.mapWith(Number),
          cost: sql<number>`coalesce(sum(-${inventoryTransactions.qty} * ${inventoryTransactions.unitCost}), 0)`.mapWith(Number),
        })
        .from(inventoryTransactions)
        .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.type, "ship"), eq(inventoryTransactions.refType, "shipment"), inArray(inventoryTransactions.refId, shipIds)))
        .groupBy(inventoryTransactions.itemId)
    : [];
  const out: OrderLineMargin[] = [];
  let estimate = zero;
  let actual = zero;
  let anyActual = false;
  let price = 0;
  for (const { l, sku, type } of lines) {
    const qty = Number(l.qty) - Number(l.qtyCancelled);
    if (qty <= 0) continue;
    const linePrice = round2(qty * Number(l.unitPrice) * (1 - Number(l.discountPct) / 100));
    price += linePrice;
    const q = quoted.find((x) => x.itemId === l.itemId);
    // Per unit, unrounded: the line's estimate is rounded once, after multiplying by the quantity.
    const unitEst: CostSet = q
      ? {
          material: Number(q.materialCost),
          labor: Number(q.laborCost),
          outside: Number(q.outsideCost),
          overhead: Number(q.overheadCost),
          total: Number(q.materialCost) + Number(q.laborCost) + Number(q.outsideCost) + Number(q.overheadCost),
        }
      : await rollUpCost(db, orgId, l.itemId, { overheadPct: pct }, Math.max(1, qty));
    estimate = add(estimate, unitEst, qty);
    // Actual: the finished work orders for this line, else the shipped cost.
    const lineWos = wos.filter((w) => w.salesOrderLineId === l.id && (w.status === "complete" || w.status === "closed") && Number(w.qtyComplete) > 0);
    const shipped = shippedCost.find((s) => s.itemId === l.itemId);
    let unitActual: number | null = null;
    let lineActual: CostSet | null = null;
    if (lineWos.length) {
      const sum = lineWos.reduce(
        (a, w) =>
          add(a, {
            material: Number(w.materialCost),
            labor: Number(w.laborCost),
            outside: Number(w.outsideCost),
            overhead: Number(w.overheadCost),
            total: Number(w.materialCost) + Number(w.laborCost) + Number(w.outsideCost) + Number(w.overheadCost),
          }),
        zero,
      );
      const made = lineWos.reduce((n, w) => n + Number(w.qtyComplete), 0);
      unitActual = round2(sum.total / made);
      lineActual = scale(sum, Math.min(qty, Number(l.qtyShipped) || qty) / made);
    } else if (shipped && shipped.qty > 0) {
      // From the shelf: the average cost at shipping, split the way the estimate was.
      unitActual = round2(shipped.cost / shipped.qty);
      lineActual = unitEst.total
        ? {
            material: round2((unitEst.material / unitEst.total) * shipped.cost),
            labor: round2((unitEst.labor / unitEst.total) * shipped.cost),
            outside: round2((unitEst.outside / unitEst.total) * shipped.cost),
            overhead: round2((unitEst.overhead / unitEst.total) * shipped.cost),
            total: round2(shipped.cost),
          }
        : {
            ...zero,
            material: round2(shipped.cost),
            total: round2(shipped.cost),
          };
      void type;
    }
    if (lineActual) {
      anyActual = true;
      // Unshipped remainder is still at estimate.
      const shippedQty = Number(l.qtyShipped);
      const rest = Math.max(0, qty - shippedQty);
      actual = add(add(actual, lineActual), unitEst, rest);
    } else actual = add(actual, unitEst, qty);
    out.push({
      lineId: l.id,
      sku,
      description: l.description,
      qty,
      shipped: Number(l.qtyShipped),
      unitPrice: Number(l.unitPrice),
      price: linePrice,
      unitEstimate: unitEst.total,
      unitActual,
      estimate: round2(unitEst.total * qty),
      actual: lineActual ? round2(lineActual.total + unitEst.total * Math.max(0, qty - Number(l.qtyShipped))) : null,
    });
  }
  const totalQty = out.reduce((n, l) => n + l.qty, 0);
  const shippedPct = totalQty ? round2((out.reduce((n, l) => n + Math.min(l.qty, l.shipped), 0) / totalQty) * 100) : 0;
  let explain: string;
  if (!anyActual) explain = `Nothing shipped yet: ${fmtMoney(estimate.total)} estimated, ${fmtMoney(round2(price - estimate.total))} margin if it costs what was quoted.`;
  else {
    const v = diff(actual, estimate);
    const biggest = [...out].filter((l) => l.unitActual !== null).sort((a, b) => Math.abs(b.actual! - b.estimate) - Math.abs(a.actual! - a.estimate))[0];
    const where = biggest && Math.abs(biggest.actual! - biggest.estimate) >= 0.5 ? ` ${biggest.sku} cost ${fmtMoney(biggest.unitActual!)} each against ${fmtMoney(biggest.unitEstimate)}.` : "";
    const parts = explainParts(v);
    explain = `${shippedPct < 100 ? `${fmtQty(shippedPct)}% shipped. ` : ""}${fmtMoney(actual.total)} against ${fmtMoney(estimate.total)} estimated${parts ? `: ${parts}` : ": on the estimate"}.${where}`;
  }
  const m = finish(price, estimate, anyActual ? actual : null, explain);
  return { ...m, number: order.number, lines: out, shippedPct };
}

/** A project: the price (fixed) or what is billed and unbilled, against the hours and expenses budgeted and logged. */
export async function projectMargin(db: DbOrTx, orgId: string, projectId: string): Promise<Margin & { number: string; hours: number; budgetHours: number }> {
  const [p] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)));
  if (!p) throw new Error("Project not found");
  const s = await projectSummary(db, orgId, projectId);
  // Estimated labour cost: the budgeted hours at the average cost rate logged so far (or the people's average rate before any time).
  const [rate] = await db
    .select({
      avg: sql<number>`coalesce(sum(${timeEntries.hours} * ${timeEntries.costRate}) / nullif(sum(${timeEntries.hours}), 0), 0)`.mapWith(Number),
    })
    .from(timeEntries)
    .where(and(eq(timeEntries.orgId, orgId), eq(timeEntries.projectId, projectId)));
  const costRate = rate?.avg || 0;
  const budgetHours = Number(p.budgetHours);
  // The quote's cost build-up when the project came from one, else hours × rate.
  const quoteCost = p.quoteId
    ? await db
        .select({
          material: sql<number>`coalesce(sum(${quoteLines.materialCost} * ${quoteLines.qty}), 0)`.mapWith(Number),
          labor: sql<number>`coalesce(sum(${quoteLines.laborCost} * ${quoteLines.qty}), 0)`.mapWith(Number),
          outside: sql<number>`coalesce(sum(${quoteLines.outsideCost} * ${quoteLines.qty}), 0)`.mapWith(Number),
          overhead: sql<number>`coalesce(sum(${quoteLines.overheadCost} * ${quoteLines.qty}), 0)`.mapWith(Number),
        })
        .from(quoteLines)
        .where(eq(quoteLines.quoteId, p.quoteId))
    : [];
  const qc = quoteCost[0];
  const estimate: CostSet =
    qc && qc.labor + qc.material + qc.outside + qc.overhead > 0
      ? {
          material: round2(qc.material),
          labor: round2(qc.labor),
          outside: round2(qc.outside),
          overhead: round2(qc.overhead),
          total: round2(qc.material + qc.labor + qc.outside + qc.overhead),
        }
      : {
          material: 0,
          labor: round2(budgetHours * costRate),
          outside: 0,
          overhead: 0,
          total: round2(budgetHours * costRate),
        };
  const actual: CostSet = {
    material: round2(s.expenseCost),
    labor: round2(s.laborCost),
    outside: 0,
    overhead: 0,
    total: round2(s.cost),
  };
  const price = p.billing === "fixed" ? Number(p.budgetAmount) : round2(s.billed + s.unbilled);
  const v = diff(actual, estimate);
  const hoursLine = budgetHours > 0 ? `${fmtQty(s.hours)} h against ${fmtQty(budgetHours)} budgeted` : `${fmtQty(s.hours)} h logged`;
  const parts = explainParts(v, { labor: hoursLine, material: "expenses" });
  const explain =
    s.hours === 0 && s.expenseCost === 0
      ? `Nothing logged yet: ${fmtMoney(estimate.total)} estimated.`
      : `${fmtMoney(actual.total)} against ${fmtMoney(estimate.total)} estimated${parts ? `: ${parts}` : `: on the estimate (${hoursLine})`}.`;
  const m = finish(price, estimate, s.hours > 0 || s.expenseCost > 0 ? actual : null, explain);
  return { ...m, number: p.number, hours: s.hours, budgetHours };
}

export type OrderMarginRow = {
  id: string;
  number: string;
  customerName: string;
  orderDate: string;
  status: string;
  price: number;
  estimate: number;
  actual: number | null;
  margin: number;
  marginPct: number | null;
};

/** Margin by sales order over a period, for the report. */
export async function orderMargins(db: DbOrTx, orgId: string, from: string, to: string, limit = 100): Promise<OrderMarginRow[]> {
  const rows = await db
    .select({ o: salesOrders, customerName: customers.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.orgId, orgId), gte(salesOrders.orderDate, from), lte(salesOrders.orderDate, to), inArray(salesOrders.status, ["partially_shipped", "shipped", "invoiced", "closed"])))
    .orderBy(desc(salesOrders.orderDate))
    .limit(limit);
  const out: OrderMarginRow[] = [];
  for (const r of rows) {
    const m = await orderMargin(db, orgId, r.o.id);
    out.push({
      id: r.o.id,
      number: r.o.number,
      customerName: r.customerName,
      orderDate: r.o.orderDate,
      status: r.o.status,
      price: m.price,
      estimate: m.estimate.total,
      actual: m.actual?.total ?? null,
      margin: m.margin,
      marginPct: m.marginPct,
    });
  }
  return out;
}
