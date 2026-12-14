/**
 * The paper trail behind what was made and shipped, read from records that
 * are already there. A shipment's stock movements name the lots that left; a
 * finished lot names the job that made it; the job's issues name the heats it
 * used; each heat has a lot record with its mill cert; the job's outside POs
 * have their receipts with the vendor's cert; and inspections are recorded
 * against the job. Nothing here is stored a second time.
 */
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import {
  attachments,
  bomRevisions,
  customerParts,
  customers,
  inspectionPlans,
  inspections,
  inventoryTransactions,
  items,
  locations,
  lots,
  purchaseOrderLines,
  purchaseOrders,
  receiptLines,
  receipts,
  salesOrders,
  shipmentLines,
  shipments,
  users,
  vendors,
  workOrderOperations,
  workOrders,
} from "@/lib/db/schema";
import { round4 } from "@/lib/money";
import { buyUnit } from "@/lib/units";
import { serialsOnShipment } from "@/modules/contract/serials";

export type TraceFile = { id: string; filename: string };

export type MaterialTrace = {
  itemId: string;
  sku: string;
  name: string;
  uom: string;
  /** The heat or lot issued; none when the stock had no number. */
  lot: string | null;
  lotId: string | null;
  qty: number;
  vendor: string | null;
  receipt: string | null;
  certs: TraceFile[];
  /** The job that made this lot, when it is one of the shop's own. */
  madeOn: JobTrace | null;
  /** The customer whose part it is, when they supplied it. */
  suppliedBy: string | null;
};

export type OutsideTrace = {
  poId: string;
  poNumber: string;
  vendor: string;
  /** The job step it is for, and what the line says. */
  opId: string | null;
  step: string | null;
  description: string;
  qty: number;
  back: number;
  cost: number;
  state: "not sent" | "out" | "partly back" | "back";
  sentOn: string | null;
  dueBack: string | null;
  backOn: Date | null;
  receipts: { id: string; number: string }[];
  certs: TraceFile[];
};

export type InspectionTrace = {
  id: string;
  plan: string;
  stage: "incoming" | "in_process" | "final";
  result: "pass" | "fail";
  qtyInspected: number;
  qtyRejected: number;
  at: Date;
  by: string | null;
};

export type JobTrace = {
  woId: string;
  number: string;
  itemId: string;
  sku: string;
  name: string;
  revision: string | null;
  /** The bill of materials revision the job was released with. */
  bomRev: string | null;
  qty: number;
  materials: MaterialTrace[];
  outside: OutsideTrace[];
  inspections: InspectionTrace[];
};

const certsFor = async (db: DbOrTx, orgId: string, entityType: "lot" | "receipt", ids: string[]) =>
  ids.length
    ? db
        .select({ id: attachments.id, filename: attachments.filename, entityId: attachments.entityId })
        .from(attachments)
        .where(and(eq(attachments.orgId, orgId), eq(attachments.entityType, entityType), inArray(attachments.entityId, ids), eq(attachments.kind, "cert"), eq(attachments.current, true)))
        .orderBy(asc(attachments.createdAt))
    : [];

/**
 * What a job used, where it went outside and how it was inspected. A lot the
 * shop made itself is followed into the job that made it, three levels down.
 * `people: false` leaves out who inspected: the one thing here that is not
 * the company's own row, so a read under the fence cannot have it.
 */
export async function jobTrace(db: DbOrTx, orgId: string, woId: string, depth = 0, opts: { people?: boolean } = {}): Promise<JobTrace | null> {
  const [row] = await db
    .select({ wo: workOrders, sku: items.sku, name: items.name, revision: items.revision, bomRev: bomRevisions.rev })
    .from(workOrders)
    .innerJoin(items, eq(items.id, workOrders.itemId))
    .leftJoin(bomRevisions, eq(bomRevisions.id, workOrders.bomRevisionId))
    .where(and(eq(workOrders.id, woId), eq(workOrders.orgId, orgId)));
  if (!row) return null;
  const [issued, pos, insp] = await Promise.all([
    // Issues less anything put back, by part and lot.
    db
      .select({ itemId: inventoryTransactions.itemId, lot: inventoryTransactions.lotNumber, qty: sql<number>`-sum(${inventoryTransactions.qty})`.mapWith(Number), sku: items.sku, name: items.name, uom: items.uom, owner: customers.name })
      .from(inventoryTransactions)
      .innerJoin(items, eq(items.id, inventoryTransactions.itemId))
      .leftJoin(customers, eq(customers.id, items.ownerCustomerId))
      .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.refType, "wo"), eq(inventoryTransactions.refId, woId), eq(inventoryTransactions.type, "issue")))
      .groupBy(inventoryTransactions.itemId, inventoryTransactions.lotNumber, items.sku, items.name, items.uom, customers.name)
      .having(sql`-sum(${inventoryTransactions.qty}) > 0.00001`)
      .orderBy(asc(items.sku), asc(inventoryTransactions.lotNumber)),
    db
      .select({ po: purchaseOrders, vendor: vendors.name })
      .from(purchaseOrders)
      .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
      .where(and(eq(purchaseOrders.orgId, orgId), eq(purchaseOrders.workOrderId, woId), ne(purchaseOrders.status, "cancelled")))
      .orderBy(asc(purchaseOrders.number)),
    db
      .select({ i: inspections, plan: inspectionPlans.name })
      .from(inspections)
      .leftJoin(inspectionPlans, eq(inspectionPlans.id, inspections.planId))
      .where(and(eq(inspections.orgId, orgId), eq(inspections.refId, woId)))
      .orderBy(asc(inspections.inspectedAt)),
  ]);
  const inspectors = [...new Set(insp.map((x) => x.i.inspectedBy).filter((x): x is string => !!x))];
  const names = new Map(opts.people !== false && inspectors.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, inspectors))).map((u) => [u.id, u.name]) : []);

  // Material: each heat's lot record, who it came from, and its cert.
  const lotNos = [...new Set(issued.map((m) => m.lot).filter((x): x is string => !!x))];
  const lotRows = lotNos.length
    ? await db
        .select({ lot: lots, vendor: vendors.name, receipt: receipts.number })
        .from(lots)
        .leftJoin(vendors, eq(vendors.id, lots.vendorId))
        .leftJoin(receipts, eq(receipts.id, lots.receiptId))
        .where(and(eq(lots.orgId, orgId), inArray(lots.lotNumber, lotNos), inArray(lots.itemId, [...new Set(issued.map((m) => m.itemId))])))
    : [];
  const lotCerts = await certsFor(db, orgId, "lot", lotRows.map((r) => r.lot.id));
  // A lot the shop made: the job whose completion put it on the shelf.
  const made =
    lotNos.length && depth < 3
      ? await db
          .select({ itemId: inventoryTransactions.itemId, lot: inventoryTransactions.lotNumber, woId: inventoryTransactions.refId })
          .from(inventoryTransactions)
          .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.type, "complete"), eq(inventoryTransactions.refType, "wo"), inArray(inventoryTransactions.lotNumber, lotNos)))
      : [];
  const materials: MaterialTrace[] = [];
  for (const m of issued) {
    const rec = m.lot ? lotRows.find((r) => r.lot.itemId === m.itemId && r.lot.lotNumber === m.lot) : undefined;
    const maker = m.lot ? made.find((x) => x.itemId === m.itemId && x.lot === m.lot && x.woId && x.woId !== woId) : undefined;
    materials.push({
      itemId: m.itemId,
      sku: m.sku,
      name: m.name,
      uom: m.uom,
      lot: m.lot,
      lotId: rec?.lot.id ?? null,
      qty: round4(m.qty),
      vendor: rec?.vendor ?? null,
      receipt: rec?.receipt ?? null,
      certs: rec ? lotCerts.filter((c) => c.entityId === rec.lot.id).map((c) => ({ id: c.id, filename: c.filename })) : [],
      madeOn: maker?.woId ? await jobTrace(db, orgId, maker.woId, depth + 1, opts) : null,
      suppliedBy: m.owner ?? null,
    });
  }

  // Outside work: each line sent out, what came back and the vendor's cert on the receipt.
  const poIds = pos.map((p) => p.po.id);
  const [poLines, rcpts] = poIds.length
    ? await Promise.all([
        db
          .select({ l: purchaseOrderLines, step: workOrderOperations.name })
          .from(purchaseOrderLines)
          .leftJoin(workOrderOperations, eq(workOrderOperations.id, purchaseOrderLines.workOrderOperationId))
          .where(and(inArray(purchaseOrderLines.poId, poIds), eq(purchaseOrderLines.lineType, "item")))
          .orderBy(asc(purchaseOrderLines.lineNo)),
        db
          .select({ r: receipts, poLineId: receiptLines.poLineId })
          .from(receiptLines)
          .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
          .where(inArray(receipts.poId, poIds))
          .orderBy(asc(receipts.receivedAt)),
      ])
    : [[], []];
  const rcptCerts = await certsFor(db, orgId, "receipt", [...new Set(rcpts.map((r) => r.r.id))]);
  const outside: OutsideTrace[] = poLines.map(({ l, step }) => {
    const p = pos.find((x) => x.po.id === l.poId)!;
    const mine = rcpts.filter((r) => r.poLineId === l.id);
    const seen = new Set<string>();
    const receiptsOf = mine.filter((r) => !seen.has(r.r.id) && seen.add(r.r.id)).map((r) => ({ id: r.r.id, number: r.r.number }));
    const back = Number(l.qtyReceived);
    const open = Number(l.qty) - back - Number(l.qtyCancelled);
    return {
      poId: p.po.id,
      poNumber: p.po.number,
      vendor: p.vendor,
      opId: l.workOrderOperationId,
      step,
      description: l.description,
      qty: Number(l.qty),
      back,
      cost: round4(Number(l.qty) * Number(l.unitCost)),
      state: p.po.status === "draft" ? "not sent" : open <= 1e-9 ? "back" : back > 0 ? "partly back" : "out",
      sentOn: p.po.status === "draft" ? null : p.po.orderDate,
      dueBack: l.expectedDate ?? p.po.expectedDate,
      backOn: mine.length ? mine[mine.length - 1].r.receivedAt : null,
      receipts: receiptsOf,
      certs: rcptCerts.filter((c) => receiptsOf.some((r) => r.id === c.entityId)).map((c) => ({ id: c.id, filename: c.filename })),
    };
  });

  return {
    woId: row.wo.id,
    number: row.wo.number,
    itemId: row.wo.itemId,
    sku: row.sku,
    name: row.name,
    revision: row.revision,
    bomRev: row.bomRev ?? null,
    qty: Number(row.wo.qty),
    materials,
    outside,
    inspections: insp.map(({ i, plan }) => ({
      id: i.id,
      plan: plan ?? (i.stage === "final" ? "Final inspection" : i.stage === "incoming" ? "Incoming inspection" : "In-process inspection"),
      stage: i.stage,
      result: i.result,
      qtyInspected: Number(i.qtyInspected),
      qtyRejected: Number(i.qtyRejected),
      at: i.inspectedAt,
      by: i.inspectedBy ? (names.get(i.inspectedBy) ?? null) : null,
    })),
  };
}

export type PaperworkLine = {
  lineId: string;
  orderLineId: string;
  itemId: string;
  sku: string;
  name: string;
  revision: string | null;
  drawing: string | null;
  qty: number;
  /** The finished lots that left, or would leave, on this line. */
  lots: string[];
  jobs: JobTrace[];
  /** The serial numbers of the units on this line, for a part that has them. */
  serials: string[];
  /** The customer's own number for the part, when they have one. */
  customerPart: string | null;
};

export type Paperwork = {
  lines: PaperworkLine[];
  /** Every mill cert behind the shipment, once each, with the heat and part it is for. */
  mill: (TraceFile & { sku: string; lot: string })[];
  /** Every outside vendor's cert, once each. */
  vendor: (TraceFile & { vendor: string; step: string; po: string })[];
  inspections: (InspectionTrace & { job: string; sku: string })[];
  /** What an auditor would ask for and is not on file. */
  missing: string[];
};

/** Every job under a job: the ones that made the lots it used, too. */
function jobsUnder(job: JobTrace): JobTrace[] {
  return [job, ...job.materials.flatMap((m) => (m.madeOn ? jobsUnder(m.madeOn) : []))];
}

/**
 * The paperwork behind a shipment: for each line the jobs that made what is on
 * it, then every cert and inspection under those jobs, and what is missing.
 * Before the shipment has left, the job is the one raised for the order line.
 */
export async function shipmentPaperwork(db: DbOrTx, orgId: string, shipmentId: string, opts: { people?: boolean } = {}): Promise<Paperwork | null> {
  const [sh] = await db.select().from(shipments).where(and(eq(shipments.id, shipmentId), eq(shipments.orgId, orgId)));
  if (!sh) return null;
  const lines = await db
    .select({ l: shipmentLines, sku: items.sku, name: items.name, revision: items.revision, drawing: items.drawingNumber })
    .from(shipmentLines)
    .innerJoin(items, eq(items.id, shipmentLines.itemId))
    .where(eq(shipmentLines.shipmentId, sh.id))
    .orderBy(asc(shipmentLines.createdAt));
  if (!lines.length) return { lines: [], mill: [], vendor: [], inspections: [], missing: [] };
  const itemIds = [...new Set(lines.map((l) => l.l.itemId))];
  const [moved, linked] = await Promise.all([
    db
      .select({ itemId: inventoryTransactions.itemId, lot: inventoryTransactions.lotNumber })
      .from(inventoryTransactions)
      .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.refType, "shipment"), eq(inventoryTransactions.refId, sh.id), eq(inventoryTransactions.type, "ship"))),
    db
      .select({ id: workOrders.id, lineId: workOrders.salesOrderLineId, number: workOrders.number, itemId: workOrders.itemId })
      .from(workOrders)
      .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.salesOrderLineId, lines.map((l) => l.l.orderLineId)), ne(workOrders.status, "cancelled"))),
  ]);
  const lotNos = [...new Set([...moved.map((m) => m.lot), ...lines.map((l) => l.l.lotNumber)].filter((x): x is string => !!x))];
  const makers = lotNos.length
    ? await db
        .select({ itemId: inventoryTransactions.itemId, lot: inventoryTransactions.lotNumber, woId: inventoryTransactions.refId })
        .from(inventoryTransactions)
        .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.type, "complete"), eq(inventoryTransactions.refType, "wo"), inArray(inventoryTransactions.itemId, itemIds), inArray(inventoryTransactions.lotNumber, lotNos)))
    : [];
  const [units, theirs] = await Promise.all([
    serialsOnShipment(db, orgId, sh.id),
    db.select({ itemId: customerParts.itemId, partNumber: customerParts.partNumber }).from(customerParts).where(and(eq(customerParts.orgId, orgId), eq(customerParts.customerId, sh.customerId), inArray(customerParts.itemId, itemIds))),
  ]);
  const cache = new Map<string, JobTrace | null>();
  const traceOf = async (woId: string) => {
    if (!cache.has(woId)) cache.set(woId, await jobTrace(db, orgId, woId, 0, opts));
    return cache.get(woId) ?? null;
  };
  const out: PaperworkLine[] = [];
  for (const x of lines) {
    const lotsOut = [...new Set([...moved.filter((m) => m.itemId === x.l.itemId).map((m) => m.lot), x.l.lotNumber].filter((v): v is string => !!v))];
    const woIds = new Set<string>();
    for (const lot of lotsOut) for (const m of makers) if (m.itemId === x.l.itemId && m.lot === lot && m.woId) woIds.add(m.woId);
    // Nothing made under these lots, or not shipped yet: the job raised for the order line.
    if (!woIds.size) for (const w of linked) if (w.lineId === x.l.orderLineId && w.itemId === x.l.itemId) woIds.add(w.id);
    const jobs = (await Promise.all([...woIds].map(traceOf))).filter((j): j is JobTrace => !!j).sort((a, b) => a.number.localeCompare(b.number));
    out.push({
      lineId: x.l.id,
      orderLineId: x.l.orderLineId,
      itemId: x.l.itemId,
      sku: x.sku,
      name: x.name,
      revision: x.revision,
      drawing: x.drawing,
      qty: Number(x.l.qty),
      lots: lotsOut,
      jobs,
      serials: units.get(x.l.id) ?? [],
      customerPart: theirs.find((t) => t.itemId === x.l.itemId)?.partNumber ?? null,
    });
  }
  const jobs = [...new Map(out.flatMap((l) => l.jobs.flatMap(jobsUnder)).map((j) => [j.woId, j])).values()];
  const mill = new Map<string, Paperwork["mill"][number]>();
  const vendor = new Map<string, Paperwork["vendor"][number]>();
  const missing: string[] = [];
  for (const j of jobs) {
    for (const m of j.materials) {
      if (m.madeOn) continue;
      for (const c of m.certs) mill.set(c.id, { ...c, sku: m.sku, lot: m.lot ?? "" });
      // A part the customer supplied came with their paperwork, not a mill's: nothing of theirs is asked for here.
      if (m.lot && !m.certs.length && !m.suppliedBy) missing.push(`No mill cert on file for ${m.sku} heat ${m.lot} (${j.number}).`);
    }
    for (const o of j.outside) {
      for (const c of o.certs) vendor.set(c.id, { ...c, vendor: o.vendor, step: o.step ?? o.description, po: o.poNumber });
      if (o.back > 0 && !o.certs.length) missing.push(`No cert from ${o.vendor} for ${o.step ?? o.description} (${o.poNumber}, ${j.number}).`);
    }
  }
  for (const l of out) {
    for (const j of l.jobs) if (!j.inspections.some((i) => i.stage === "final")) missing.push(`No final inspection recorded for ${j.number} (${j.sku}).`);
  }
  return {
    lines: out,
    mill: [...mill.values()],
    vendor: [...vendor.values()],
    inspections: jobs.flatMap((j) => j.inspections.map((i) => ({ ...i, job: j.number, sku: j.sku }))),
    missing: [...new Set(missing)],
  };
}

export type LotStory = {
  lot: typeof lots.$inferSelect;
  sku: string;
  name: string;
  uom: string;
  /** The unit the part is bought in and the stock units one holds, when that is another unit. */
  buy: { uom: string; factor: number } | null;
  vendor: string | null;
  /** The customer who supplied it, when the part is theirs. */
  customer: { id: string; name: string } | null;
  receipt: { id: string; number: string; poId: string; poNumber: string } | null;
  /** The job that made it, when it is the shop's own. */
  madeOn: { id: string; number: string } | null;
  certs: (typeof attachments.$inferSelect)[];
  onHand: { location: string; qty: number }[];
  /** Jobs it was issued to, and what each made. */
  jobs: { woId: string; number: string; sku: string; name: string; qty: number; status: string }[];
  /** Shipments it left on, directly or inside what those jobs made. */
  shipments: { id: string; number: string; customer: string; shippedAt: Date | null; sku: string; via: string | null }[];
  /** Anything else that took it off the shelf or put it back. */
  other: { type: string; qty: number }[];
};

/** Where a lot came from and everywhere it went: the question a recall or a bad heat asks. */
export async function lotStory(db: DbOrTx, orgId: string, lotId: string): Promise<LotStory | null> {
  const [row] = await db
    .select({ lot: lots, sku: items.sku, name: items.name, uom: items.uom, purchaseUom: items.purchaseUom, purchaseFactor: items.purchaseFactor, vendor: vendors.name, ownerId: items.ownerCustomerId, owner: customers.name })
    .from(lots)
    .innerJoin(items, eq(items.id, lots.itemId))
    .leftJoin(vendors, eq(vendors.id, lots.vendorId))
    .leftJoin(customers, eq(customers.id, items.ownerCustomerId))
    .where(and(eq(lots.id, lotId), eq(lots.orgId, orgId)));
  if (!row) return null;
  const bought = buyUnit(row);
  const mine = and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.itemId, row.lot.itemId), eq(inventoryTransactions.lotNumber, row.lot.lotNumber));
  const [receipt, certs, held, moves] = await Promise.all([
    row.lot.receiptId
      ? db
          .select({ id: receipts.id, number: receipts.number, poId: purchaseOrders.id, poNumber: purchaseOrders.number })
          .from(receipts)
          .innerJoin(purchaseOrders, eq(purchaseOrders.id, receipts.poId))
          .where(eq(receipts.id, row.lot.receiptId))
          .then((r) => r[0] ?? null)
      : Promise.resolve(null),
    db.select().from(attachments).where(and(eq(attachments.orgId, orgId), eq(attachments.entityType, "lot"), eq(attachments.entityId, row.lot.id))).orderBy(asc(attachments.createdAt)),
    db
      .select({ location: locations.code, qty: sql<number>`sum(${inventoryTransactions.qty})`.mapWith(Number) })
      .from(inventoryTransactions)
      .innerJoin(locations, eq(locations.id, inventoryTransactions.locationId))
      .where(mine)
      .groupBy(locations.code)
      .having(sql`abs(sum(${inventoryTransactions.qty})) > 0.00001`),
    db
      .select({ type: inventoryTransactions.type, refType: inventoryTransactions.refType, refId: inventoryTransactions.refId, qty: sql<number>`sum(${inventoryTransactions.qty})`.mapWith(Number) })
      .from(inventoryTransactions)
      .where(mine)
      .groupBy(inventoryTransactions.type, inventoryTransactions.refType, inventoryTransactions.refId),
  ]);
  const issuedTo = moves.filter((m) => m.type === "issue" && m.refType === "wo" && m.refId && -m.qty > 1e-9);
  const madeBy = moves.find((m) => m.type === "complete" && m.refType === "wo" && m.refId);
  const woIds = [...new Set([...issuedTo.map((m) => m.refId as string), ...(madeBy?.refId ? [madeBy.refId] : [])])];
  const wos = woIds.length
    ? await db
        .select({ id: workOrders.id, number: workOrders.number, status: workOrders.status, itemId: workOrders.itemId, sku: items.sku, name: items.name })
        .from(workOrders)
        .innerJoin(items, eq(items.id, workOrders.itemId))
        .where(and(eq(workOrders.orgId, orgId), inArray(workOrders.id, woIds)))
    : [];
  const jobs = issuedTo
    .map((m) => {
      const w = wos.find((x) => x.id === m.refId);
      return w ? { woId: w.id, number: w.number, sku: w.sku, name: w.name, qty: round4(-m.qty), status: w.status } : null;
    })
    .filter((j): j is NonNullable<typeof j> => !!j)
    .sort((a, b) => a.number.localeCompare(b.number));

  // Shipments: this lot itself, and the finished lots of the jobs it went into.
  const usedIn = wos.filter((w) => jobs.some((j) => j.woId === w.id));
  const finished = usedIn.length
    ? await db
        .select({ itemId: inventoryTransactions.itemId, lot: inventoryTransactions.lotNumber, woId: inventoryTransactions.refId })
        .from(inventoryTransactions)
        .where(and(eq(inventoryTransactions.orgId, orgId), eq(inventoryTransactions.type, "complete"), eq(inventoryTransactions.refType, "wo"), inArray(inventoryTransactions.refId, usedIn.map((w) => w.id))))
    : [];
  const shipKeys = [{ itemId: row.lot.itemId, lot: row.lot.lotNumber, via: null as string | null }, ...finished.filter((f) => f.lot).map((f) => ({ itemId: f.itemId, lot: f.lot as string, via: wos.find((w) => w.id === f.woId)?.number ?? null }))];
  const shipped = await db
    .select({ id: shipments.id, number: shipments.number, shippedAt: shipments.shippedAt, customer: customers.name, itemId: inventoryTransactions.itemId, lot: inventoryTransactions.lotNumber, sku: items.sku })
    .from(inventoryTransactions)
    .innerJoin(shipments, eq(shipments.id, inventoryTransactions.refId))
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .innerJoin(items, eq(items.id, inventoryTransactions.itemId))
    .where(
      and(
        eq(inventoryTransactions.orgId, orgId),
        eq(inventoryTransactions.type, "ship"),
        eq(inventoryTransactions.refType, "shipment"),
        inArray(inventoryTransactions.itemId, [...new Set(shipKeys.map((k) => k.itemId))]),
        inArray(inventoryTransactions.lotNumber, [...new Set(shipKeys.map((k) => k.lot))]),
      ),
    )
    .orderBy(asc(shipments.shippedAt));
  const seen = new Set<string>();
  const shipmentsOut: LotStory["shipments"] = [];
  for (const s of shipped) {
    const key = shipKeys.find((k) => k.itemId === s.itemId && k.lot === s.lot);
    if (!key || seen.has(`${s.id}|${s.itemId}`)) continue;
    seen.add(`${s.id}|${s.itemId}`);
    shipmentsOut.push({ id: s.id, number: s.number, customer: s.customer, shippedAt: s.shippedAt, sku: s.sku, via: key.via });
  }
  const other = new Map<string, number>();
  for (const m of moves) {
    if (m.type === "receipt" || m.type === "complete" || (m.type === "ship" && m.refType !== "customer") || m.type === "move_in" || m.type === "move_out" || (m.type === "issue" && m.refType === "wo")) continue;
    // What went back to the customer who supplied it is named for what it is.
    const kind = m.type === "ship" ? "returned to the customer" : m.type;
    other.set(kind, round4((other.get(kind) ?? 0) + m.qty));
  }
  const maker = madeBy ? wos.find((w) => w.id === madeBy.refId) : undefined;
  return {
    lot: row.lot,
    sku: row.sku,
    name: row.name,
    uom: row.uom,
    buy: bought.converts ? { uom: bought.uom, factor: bought.factor } : null,
    vendor: row.vendor,
    customer: row.ownerId ? { id: row.ownerId, name: row.owner ?? "the customer" } : null,
    receipt,
    madeOn: maker ? { id: maker.id, number: maker.number } : null,
    certs,
    onHand: held.map((h) => ({ location: h.location, qty: round4(h.qty) })),
    jobs,
    shipments: shipmentsOut,
    other: [...other.entries()].filter(([, q]) => Math.abs(q) > 1e-9).map(([type, qty]) => ({ type, qty })),
  };
}

/**
 * Lots by number, newest first: the list a heat number is looked up in.
 * `from` narrows it to what vendors sent, or to what was made or counted in
 * here; a search looks through both.
 */
export async function listLots(db: DbOrTx, orgId: string, q?: string, limit = 200, from?: "vendors" | "customers" | "here") {
  const like = q?.trim()
    ? sql`(${lots.lotNumber} ilike ${`%${q.trim()}%`} or ${items.sku} ilike ${`%${q.trim()}%`})`
    : from === "vendors"
      ? sql`${lots.vendorId} is not null`
      : from === "customers"
        ? sql`${items.ownerCustomerId} is not null`
        : from === "here"
          ? sql`${lots.vendorId} is null and ${items.ownerCustomerId} is null`
          : undefined;
  const rows = await db
    .select({ lot: lots, sku: items.sku, name: items.name, uom: items.uom, vendor: vendors.name, customer: customers.name })
    .from(lots)
    .innerJoin(items, eq(items.id, lots.itemId))
    .leftJoin(vendors, eq(vendors.id, lots.vendorId))
    .leftJoin(customers, eq(customers.id, items.ownerCustomerId))
    .where(and(eq(lots.orgId, orgId), like))
    .orderBy(sql`${lots.receivedAt} desc nulls last`, asc(lots.lotNumber))
    .limit(limit);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.lot.id);
  const [certs, held] = await Promise.all([
    db
      .select({ entityId: attachments.entityId, n: sql<number>`count(*)`.mapWith(Number) })
      .from(attachments)
      .where(and(eq(attachments.orgId, orgId), eq(attachments.entityType, "lot"), inArray(attachments.entityId, ids), eq(attachments.kind, "cert"), eq(attachments.current, true)))
      .groupBy(attachments.entityId),
    db
      .select({ itemId: inventoryTransactions.itemId, lot: inventoryTransactions.lotNumber, qty: sql<number>`sum(${inventoryTransactions.qty})`.mapWith(Number) })
      .from(inventoryTransactions)
      .where(and(eq(inventoryTransactions.orgId, orgId), inArray(inventoryTransactions.itemId, [...new Set(rows.map((r) => r.lot.itemId))]), inArray(inventoryTransactions.lotNumber, [...new Set(rows.map((r) => r.lot.lotNumber))])))
      .groupBy(inventoryTransactions.itemId, inventoryTransactions.lotNumber),
  ]);
  return rows.map((r) => ({
    ...r,
    certs: certs.find((c) => c.entityId === r.lot.id)?.n ?? 0,
    onHand: round4(held.find((h) => h.itemId === r.lot.itemId && h.lot === r.lot.lotNumber)?.qty ?? 0),
  }));
}

/** The order and customer a shipment is for: what the paperwork pages head themselves with. */
export async function shipmentHead(db: DbOrTx, orgId: string, shipmentId: string) {
  const [row] = await db
    .select({ s: shipments, order: salesOrders, customer: customers })
    .from(shipments)
    .innerJoin(salesOrders, eq(salesOrders.id, shipments.orderId))
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .where(and(eq(shipments.id, shipmentId), eq(shipments.orgId, orgId)));
  return row ?? null;
}

/** How many lots vendors sent, and how many were made or counted in here: the two lists on Lots and certs. */
export async function lotCounts(db: DbOrTx, orgId: string) {
  const [row] = await db
    .select({
      vendors: sql<number>`count(*) filter (where ${lots.vendorId} is not null)`.mapWith(Number),
      customers: sql<number>`count(*) filter (where ${items.ownerCustomerId} is not null)`.mapWith(Number),
      here: sql<number>`count(*) filter (where ${lots.vendorId} is null and ${items.ownerCustomerId} is null)`.mapWith(Number),
      // The outer table is named in full inside the subquery: a bare column there would be the attachment's own.
      noCert: sql<number>`count(*) filter (where ${lots.vendorId} is not null and not exists (select 1 from attachments a where a.org_id = lots.org_id and a.entity_type = 'lot' and a.entity_id = lots.id and a.kind = 'cert' and a.current))`.mapWith(Number),
    })
    .from(lots)
    .innerJoin(items, eq(items.id, lots.itemId))
    .where(eq(lots.orgId, orgId));
  return { vendors: row?.vendors ?? 0, customers: row?.customers ?? 0, here: row?.here ?? 0, noCert: row?.noCert ?? 0 };
}
