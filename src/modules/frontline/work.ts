import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  countLines,
  countSessions,
  customers,
  employees,
  inventoryTransactions,
  items,
  laborEntries,
  locations,
  projects,
  purchaseOrderLines,
  purchaseOrders,
  salesOrderLines,
  salesOrders,
  shipments,
  timeEntries,
  vendors,
  workCenters,
  workOrderMaterials,
  workOrderOperations,
  workOrders,
} from "@/lib/db/schema";
import { addDays, round4, today } from "@/lib/money";
import { ownPlacesFirst } from "@/lib/pick";
import { loadSchedule } from "@/modules/schedule/service";

/**
 * What the front line sees: one person's running job or timer, the jobs at
 * the work centres they use, what is arriving, what to count, what to ship,
 * the projects they work on. Read models only; the actions are elsewhere.
 */

/** The operation someone is clocked in on, if any. */
export async function runningJob(db: DbOrTx, orgId: string, employeeId: string) {
  const [row] = await db
    .select({ entry: laborEntries, op: workOrderOperations, wo: workOrders, sku: items.sku, itemName: items.name })
    .from(laborEntries)
    .innerJoin(workOrderOperations, eq(workOrderOperations.id, laborEntries.workOrderOperationId))
    .innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId))
    .innerJoin(items, eq(items.id, workOrders.itemId))
    .where(and(eq(laborEntries.orgId, orgId), eq(laborEntries.employeeId, employeeId), isNull(laborEntries.endedAt)))
    .limit(1);
  return row ?? null;
}

/** The project timer someone has running, if any. */
export async function runningTimer(db: DbOrTx, orgId: string, employeeId: string) {
  const [row] = await db
    .select({ entry: timeEntries, project: projects })
    .from(timeEntries)
    .innerJoin(projects, eq(projects.id, timeEntries.projectId))
    .where(and(eq(timeEntries.orgId, orgId), eq(timeEntries.employeeId, employeeId), isNotNull(timeEntries.startedAt), isNull(timeEntries.endedAt)))
    .limit(1);
  return row ?? null;
}

/**
 * Open operations, by work center, in the order the schedule runs them: the
 * first three under each work center are what it does next. "Mine" means at
 * the work centres this person has clocked on in the last month; someone new
 * sees everything.
 */
export async function jobsFor(db: DbOrTx, orgId: string, employeeId: string, opts: { all?: boolean; today?: string } = {}) {
  const since = new Date(`${addDays(today(), -30)}T00:00:00Z`);
  const usual = opts.all
    ? []
    : (
        await db
          .selectDistinct({ wc: workOrderOperations.workCenterId })
          .from(laborEntries)
          .innerJoin(workOrderOperations, eq(workOrderOperations.id, laborEntries.workOrderOperationId))
          .where(and(eq(laborEntries.orgId, orgId), eq(laborEntries.employeeId, employeeId), gte(laborEntries.startedAt, since)))
      )
        .map((r) => r.wc)
        .filter((w): w is string => !!w);
  const [found, plan] = await Promise.all([
    db
      .select({
        op: workOrderOperations,
        woId: workOrders.id,
        woNumber: workOrders.number,
        woQty: workOrders.qty,
        priority: workOrders.priority,
        dueDate: workOrders.dueDate,
        sku: items.sku,
        itemName: items.name,
        wc: workCenters.name,
        wcCode: workCenters.code,
      })
      .from(workOrderOperations)
      .innerJoin(workOrders, eq(workOrders.id, workOrderOperations.workOrderId))
      .innerJoin(items, eq(items.id, workOrders.itemId))
      .leftJoin(workCenters, eq(workCenters.id, workOrderOperations.workCenterId))
      .where(and(eq(workOrderOperations.orgId, orgId), inArray(workOrders.status, ["released", "in_progress"]), inArray(workOrderOperations.status, ["pending", "in_progress"])))
      .orderBy(asc(workOrders.priority), asc(workOrders.dueDate), asc(workOrders.number), asc(workOrderOperations.seq)),
    loadSchedule(db, orgId, { today: opts.today }),
  ]);
  // Where each step stands at its work center, and when the plan runs it.
  const place = new Map<string, { at: number; startOn: string; endOn: string; here: boolean; out: boolean; note: string | null; daysLate: number }>();
  for (const c of plan.centers) {
    c.next.filter((r) => r.job.status !== "planned").forEach((r, i) => place.set(r.step.opId, { at: i, startOn: r.step.startOn, endOn: r.step.endOn, here: r.here, out: false, note: r.note, daysLate: r.job.daysLate }));
  }
  for (const r of plan.outside) place.set(r.step.opId, { at: 0, startOn: r.step.startOn, endOn: r.step.endOn, here: r.here, out: r.step.out, note: r.note, daysLate: r.job.daysLate });
  const code = (r: { wcCode: string | null }) => (r.wcCode === null ? 1 : 0);
  const rows = found
    .map((r) => ({ ...r, plan: place.get(r.op.id) ?? null }))
    // A vendor's step is listed once the parts are ready to go or already out, not while the job is still steps away from it.
    .filter((r) => !r.op.outsideVendorId || !r.plan || r.plan.here || r.plan.out)
    // Work centers by name, vendors' steps last; within each, the order the schedule runs them.
    .sort((a, b) => code(a) - code(b) || (a.wc ?? "").localeCompare(b.wc ?? "") || (a.plan?.at ?? 999) - (b.plan?.at ?? 999) || (a.plan?.endOn ?? "").localeCompare(b.plan?.endOn ?? ""));
  const mine = usual.length ? rows.filter((r) => r.op.workCenterId && usual.includes(r.op.workCenterId)) : rows;
  // One group for each work center, and one for the steps a vendor does.
  const groups: { id: string; name: string; jobs: typeof mine }[] = [];
  for (const r of mine) {
    const id = r.op.workCenterId ?? "outside";
    let g = groups.find((x) => x.id === id);
    if (!g) groups.push((g = { id, name: r.wc ?? (r.op.outsideVendorId ? "At vendors" : "No work center"), jobs: [] }));
    g.jobs.push(r);
  }
  return { jobs: mine, groups, today: plan.today, filtered: usual.length > 0 && mine.length !== rows.length, total: rows.length };
}

/** A work order with its steps and materials, for the job screen. */
export async function jobDetail(db: DbOrTx, orgId: string, woId: string) {
  const [wo] = await db
    .select({ wo: workOrders, sku: items.sku, itemName: items.name, uom: items.uom, trackLots: items.trackLots, defaultLocationId: items.defaultLocationId })
    .from(workOrders)
    .innerJoin(items, eq(items.id, workOrders.itemId))
    .where(and(eq(workOrders.id, woId), eq(workOrders.orgId, orgId)));
  if (!wo) return null;
  const [ops, mats, running] = await Promise.all([
    db
      .select({ op: workOrderOperations, wc: workCenters.name })
      .from(workOrderOperations)
      .leftJoin(workCenters, eq(workCenters.id, workOrderOperations.workCenterId))
      .where(eq(workOrderOperations.workOrderId, woId))
      .orderBy(asc(workOrderOperations.seq)),
    db
      .select({ m: workOrderMaterials, sku: items.sku, name: items.name, uom: items.uom, defaultLocationId: items.defaultLocationId })
      .from(workOrderMaterials)
      .innerJoin(items, eq(items.id, workOrderMaterials.itemId))
      .where(eq(workOrderMaterials.workOrderId, woId))
      .orderBy(asc(items.sku)),
    db
      .select({ entry: laborEntries, who: employees.name })
      .from(laborEntries)
      .innerJoin(employees, eq(employees.id, laborEntries.employeeId))
      .innerJoin(workOrderOperations, eq(workOrderOperations.id, laborEntries.workOrderOperationId))
      .where(and(eq(workOrderOperations.workOrderId, woId), isNull(laborEntries.endedAt))),
  ]);
  return { ...wo, ops, mats, running };
}

/** Purchase orders with something still to arrive, soonest first. */
export async function arriving(db: DbOrTx, orgId: string) {
  const pos = await db
    .select({ po: purchaseOrders, vendor: vendors.name })
    .from(purchaseOrders)
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .where(and(eq(purchaseOrders.orgId, orgId), inArray(purchaseOrders.status, ["sent", "confirmed", "partially_received"])))
    .orderBy(asc(purchaseOrders.expectedDate), asc(purchaseOrders.number));
  if (!pos.length) return [];
  const lines = await db
    .select({
      poId: purchaseOrderLines.poId,
      open: sql<number>`sum(${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived} - ${purchaseOrderLines.qtyCancelled})`.mapWith(Number),
      n: sql<number>`count(*)`.mapWith(Number),
    })
    .from(purchaseOrderLines)
    .where(
      and(
        inArray(
          purchaseOrderLines.poId,
          pos.map((p) => p.po.id),
        ),
        eq(purchaseOrderLines.lineType, "item"),
        sql`${purchaseOrderLines.qty} - ${purchaseOrderLines.qtyReceived} - ${purchaseOrderLines.qtyCancelled} > 0`,
      ),
    )
    .groupBy(purchaseOrderLines.poId);
  return pos.map((p) => ({ ...p, openLines: lines.find((l) => l.poId === p.po.id)?.n ?? 0, openQty: lines.find((l) => l.poId === p.po.id)?.open ?? 0 })).filter((p) => p.openLines > 0);
}

/**
 * Orders with something left to ship, and shipments packed but not gone.
 * An order is ready when the shelf holds every open line, partly ready when it
 * holds some; ready ones come first, then by promise date.
 */
export async function toShip(db: DbOrTx, orgId: string) {
  const orders = await db
    .select({ o: salesOrders, customer: customers.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId))
    .where(and(eq(salesOrders.orgId, orgId), inArray(salesOrders.status, ["confirmed", "in_production", "partially_shipped"]), isNull(salesOrders.holdReason)))
    .orderBy(asc(salesOrders.promisedDate), asc(salesOrders.number));
  const lines = orders.length
    ? await db
        .select({
          orderId: salesOrderLines.orderId,
          itemId: salesOrderLines.itemId,
          type: items.type,
          open: sql<number>`${salesOrderLines.qty} - ${salesOrderLines.qtyShipped} - ${salesOrderLines.qtyCancelled}`.mapWith(Number),
        })
        .from(salesOrderLines)
        .innerJoin(items, eq(items.id, salesOrderLines.itemId))
        .where(
          and(
            inArray(
              salesOrderLines.orderId,
              orders.map((o) => o.o.id),
            ),
            sql`${salesOrderLines.qty} - ${salesOrderLines.qtyShipped} - ${salesOrderLines.qtyCancelled} > 0`,
          ),
        )
    : [];
  const goods = [...new Set(lines.filter((l) => l.type !== "service").map((l) => l.itemId))];
  const shelf = goods.length
    ? await db
        .select({ itemId: inventoryTransactions.itemId, qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number) })
        .from(inventoryTransactions)
        .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
        .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.itemId, goods), sql`${locations.type} <> 'wip'`))
        .groupBy(inventoryTransactions.itemId)
    : [];
  const onShelf = new Map(shelf.map((r) => [r.itemId, r.qty]));
  const open = orders.map((o) => {
    const mine = lines.filter((l) => l.orderId === o.o.id);
    const goodsLines = mine.filter((l) => l.type !== "service");
    const covered = goodsLines.filter((l) => (onShelf.get(l.itemId) ?? 0) + 1e-9 >= l.open).length;
    const some = goodsLines.filter((l) => (onShelf.get(l.itemId) ?? 0) > 1e-9).length;
    return { orderId: o.o.id, n: mine.length, ready: covered === goodsLines.length, partly: some > 0 };
  });
  const drafts = await db
    .select({ s: shipments, customer: customers.name, order: salesOrders.number })
    .from(shipments)
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .innerJoin(salesOrders, eq(salesOrders.id, shipments.orderId))
    .where(and(eq(shipments.orgId, orgId), eq(shipments.status, "draft")))
    .orderBy(asc(shipments.number));
  const rank = (x: { ready: boolean; partly: boolean }) => (x.ready ? 0 : x.partly ? 1 : 2);
  const list = orders
    .map((o) => {
      const x = open.find((y) => y.orderId === o.o.id);
      return { ...o, openLines: x?.n ?? 0, ready: !!x?.ready, partly: !!x?.partly };
    })
    .filter((o) => o.openLines > 0)
    .sort((a, b) => rank(a) - rank(b));
  return { orders: list, drafts };
}

/** Count sheets still being counted. */
export async function openCounts(db: DbOrTx, orgId: string) {
  const sessions = await db
    .select({ s: countSessions, location: locations.code })
    .from(countSessions)
    .leftJoin(locations, eq(locations.id, countSessions.locationId))
    .where(and(eq(countSessions.orgId, orgId), eq(countSessions.status, "open")))
    .orderBy(asc(countSessions.createdAt));
  if (!sessions.length) return [];
  const left = await db
    .select({ sessionId: countLines.sessionId, n: sql<number>`count(*)`.mapWith(Number) })
    .from(countLines)
    .where(
      and(
        inArray(
          countLines.sessionId,
          sessions.map((s) => s.s.id),
        ),
        inArray(countLines.status, ["pending", "recount"]),
      ),
    )
    .groupBy(countLines.sessionId);
  return sessions.map((s) => ({ ...s, left: left.find((l) => l.sessionId === s.s.id)?.n ?? 0 }));
}

/** Projects someone can log time on: theirs from the last month first, then the other open ones. */
export async function projectsFor(db: DbOrTx, orgId: string, employeeId: string) {
  const open = await db
    .select({ p: projects, customer: customers.name })
    .from(projects)
    .leftJoin(customers, eq(customers.id, projects.customerId))
    .where(and(eq(projects.orgId, orgId), inArray(projects.status, ["planned", "active"])))
    .orderBy(desc(projects.updatedAt));
  const recent = await db
    .selectDistinct({ projectId: timeEntries.projectId })
    .from(timeEntries)
    .where(and(eq(timeEntries.orgId, orgId), eq(timeEntries.employeeId, employeeId), gte(timeEntries.workDate, addDays(today(), -30))));
  const mine = new Set(recent.map((r) => r.projectId));
  return [...open.filter((p) => mine.has(p.p.id)).map((p) => ({ ...p, mine: true })), ...open.filter((p) => !mine.has(p.p.id)).map((p) => ({ ...p, mine: false }))];
}

/** On hand by location and lot for one item. */
export async function itemStock(db: DbOrTx, orgId: string, itemId: string) {
  return db
    .select({
      locationId: locations.id,
      code: locations.code,
      name: locations.name,
      lotNumber: inventoryTransactions.lotNumber,
      qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number),
    })
    .from(inventoryTransactions)
    .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
    .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.itemId, itemId)))
    .groupBy(locations.id, inventoryTransactions.lotNumber)
    .having(sql`abs(sum(${inventoryTransactions.qty})) > 0.00001`)
    .orderBy(asc(locations.code));
}

/** What is on the shelf at one location. */
export async function locationStock(db: DbOrTx, orgId: string, locationId: string) {
  const rows = await db
    .select({
      itemId: items.id,
      sku: items.sku,
      name: items.name,
      uom: items.uom,
      lotNumber: inventoryTransactions.lotNumber,
      qty: sql<number>`coalesce(sum(${inventoryTransactions.qty}), 0)`.mapWith(Number),
    })
    .from(inventoryTransactions)
    .innerJoin(items, eq(items.id, inventoryTransactions.itemId))
    .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.locationId, locationId)))
    .groupBy(items.id, inventoryTransactions.lotNumber)
    .having(sql`abs(sum(${inventoryTransactions.qty})) > 0.00001`)
    .orderBy(asc(items.sku));
  return rows.map((r) => ({ ...r, qty: round4(r.qty) }));
}

export async function stockLocations(db: DbOrTx, orgId: string) {
  return db
    .select({ id: locations.id, code: locations.code, name: locations.name, type: locations.type })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.active, true)))
    .orderBy(ownPlacesFirst, asc(locations.code));
}

/** Where things go when the device does not say: the device's location, else the first stock location. */
export async function homeLocation(db: DbOrTx, orgId: string, deviceLocationId: string | null) {
  if (deviceLocationId) return deviceLocationId;
  const [loc] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.type, "stock"), eq(locations.active, true)))
    .orderBy(asc(locations.code))
    .limit(1);
  return loc?.id ?? null;
}
