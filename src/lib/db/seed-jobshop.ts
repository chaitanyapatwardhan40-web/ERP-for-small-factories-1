/**
 * The job-shop sample: a machine and fabrication shop that makes parts to its
 * customers' drawings. Repeat customers reorder their parts every few weeks,
 * so each part has a history to quote from (what it sold for, how its last
 * job ran against the estimate); parts go out for anodizing, passivating and
 * powder coat; one part came from a quote for a part never made before, and
 * another such quote is out now. A short line of its own products (soft jaws,
 * a fixture plate, T-slot nuts) sells from stock on its order page.
 *
 * Everything goes through the services the app uses, so stock, jobs and the
 * books agree by construction. Nothing here writes a calendar date or a month
 * name into text: the demo image is rolled forward when it loads.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "./index";
import {
  accounts,
  activities,
  attachments,
  bomLines,
  bomRevisions,
  customers,
  employees,
  items,
  leads,
  locations,
  lots,
  memberships,
  ncrs,
  orgs,
  purchaseOrderLines,
  quotes,
  routingOperations,
  routings,
  salesOrderLines,
  salesOrders,
  vendorItems,
  vendors,
  workCenters,
  workOrderMaterials,
  workOrderOperations,
  workOrders,
  type OrgSettings,
} from "./schema";
import type { DemoUsers } from "./seed";
import { createOrg } from "@/modules/platform/service";
import { moveStock, onHand } from "@/modules/inventory/service";
import { postJournal } from "@/modules/books/service";
import { createBillFromPo, createExpenseBill, createPurchaseOrder, payBill, receivePurchaseOrder, setPoStatus } from "@/modules/purchasing/service";
import { confirmOrder, createOrder, createQuote } from "@/modules/sales/service";
import { winQuote } from "@/modules/sales/win";
import { completeWorkOrder, createWorkOrder, createWorkOrdersForOrder, issueAllMaterials, recordLabor, releaseWorkOrder } from "@/modules/production/service";
import { createInvoiceFromShipment, recordCustomerPayment, shipOrderInFull } from "@/modules/shipping/service";
import { refreshStandardCost } from "@/modules/items/service";
import { nextNumber } from "@/lib/numbering";
import { addDays, round2, round4, today } from "@/lib/money";
import { perFromOne, type Estimate } from "@/lib/estimate";
import { sampleDrawingKey } from "@/modules/documents/sample-drawing";
import { SAMPLE_JOB_SHOP } from "@/content/samples";

export const JOB_SHOP = SAMPLE_JOB_SHOP;

// Deterministic, with its own sequence.
let seed = 314;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const at = (iso: string, hour = 15) => new Date(`${iso}T${String(hour).padStart(2, "0")}:00:00`);
const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000);
const OVERHEAD = 30;

type Bom = [string, { from?: number; per?: number }][];
/** Name, then a work center code, or "@" and a vendor for outside processing; setup hours, run minutes a part, outside cost a part. */
type Step = [string, string, number, number, number?];
type PartDef = { sku: string; name: string; customer: string | null; rev: string; batch: number; bom: Bom; steps: Step[]; web?: boolean };

const PARTS: PartDef[] = [
  { sku: "CR-4410", name: "Gripper mount plate", customer: "Cobalt Robotics", rev: "C", batch: 50, bom: [["PLATE-6061-500", { from: 12 }], ["HELICOIL-1420", { per: 4 }]], steps: [["Saw blanks", "SAW", 0.25, 2], ["Mill complete", "MILL", 1.25, 14], ["Deburr", "DEBURR", 0, 4], ["Anodize black", "@Great Lakes Anodizing", 0, 0, 2.1], ["Inspect", "INSP", 0.25, 1.5]] },
  { sku: "CR-4415", name: "Finger jaw", customer: "Cobalt Robotics", rev: "A", batch: 100, bom: [["PLATE-6061-250", { from: 24 }]], steps: [["Saw blanks", "SAW", 0.2, 1], ["Mill", "MILL", 1, 6], ["Deburr", "DEBURR", 0, 2], ["Anodize clear", "@Great Lakes Anodizing", 0, 0, 1.2], ["Inspect", "INSP", 0.25, 1]] },
  { sku: "HAG-1030", name: "Hitch bracket, welded", customer: "Halvorsen Ag Equipment", rev: "A", batch: 20, bom: [["TUBE-STL-2X2", { from: 10 }], ["SHEET-CRS-14", { from: 30 }]], steps: [["Saw tube", "SAW", 0.25, 3], ["Laser gussets", "LASER", 0.3, 1.2], ["Weld", "WELD", 0.75, 18], ["Powder coat black", "@Bay City Powder Coat", 0, 0, 6.5], ["Inspect", "INSP", 0.25, 2]] },
  { sku: "PM-118", name: "Sensor housing", customer: "Pinecrest Medical Devices", rev: "D", batch: 40, bom: [["BAR-6061-150", { from: 40 }]], steps: [["Saw blanks", "SAW", 0.25, 1], ["Turn", "LATHE", 1.5, 9], ["Mill flats", "MILL", 1, 7], ["Deburr", "DEBURR", 0, 3], ["Anodize clear", "@Great Lakes Anodizing", 0, 0, 1.6], ["Inspect", "INSP", 0.5, 2]] },
  { sku: "LPM-220", name: "Guard panel", customer: "Lakeview Packaging Machinery", rev: "B", batch: 30, bom: [["SHEET-CRS-14", { from: 6 }], ["PEM-NUT-1032", { per: 6 }]], steps: [["Laser cut", "LASER", 0.3, 4], ["Press hardware", "DEBURR", 0.1, 2], ["Form", "BRAKE", 0.5, 4], ["Powder coat safety yellow", "@Bay City Powder Coat", 0, 0, 9], ["Inspect", "INSP", 0.2, 1]] },
  { sku: "BW-7702", name: "Pump shaft, 316", customer: "Brightwater Pumps", rev: "C", batch: 25, bom: [["BAR-316-100", { from: 8 }]], steps: [["Saw blanks", "SAW", 0.25, 2], ["Turn", "LATHE", 1.75, 16], ["Mill keyway", "MILL", 0.75, 5], ["Passivate", "@Great Lakes Anodizing", 0, 0, 2.25], ["Inspect", "INSP", 0.5, 2]] },
  // The shop's own products, made to stock and sold on its order page.
  { sku: "SJ-6-AL", name: "Soft jaws, 6 in aluminum (pair)", customer: null, rev: "A", batch: 40, web: true, bom: [["PLATE-6061-500", { from: 16 }]], steps: [["Saw blanks", "SAW", 0.2, 1], ["Mill", "MILL", 0.75, 5], ["Deburr", "DEBURR", 0, 1]] },
  { sku: "FP-1218", name: "Fixture plate, 12 x 18 aluminum", customer: null, rev: "A", batch: 6, web: true, bom: [["PLATE-6061-500", { per: 1 }]], steps: [["Saw", "SAW", 0.25, 6], ["Mill and tap the grid", "MILL", 1, 45], ["Deburr", "DEBURR", 0, 8], ["Anodize black", "@Great Lakes Anodizing", 0, 0, 14], ["Inspect", "INSP", 0.1, 3]] },
  { sku: "TSN-12", name: "T-slot nuts, M12 (set of 4)", customer: null, rev: "A", batch: 50, web: true, bom: [["BAR-1018-075", { from: 48 }]], steps: [["Saw", "SAW", 0.2, 0.5], ["Mill and tap", "MILL", 0.75, 3], ["Deburr", "DEBURR", 0, 1]] },
];

// sku, name, cost, reorder point, reorder qty, vendor, lead days. Cost and quantities are for the piece as it is bought: a plate, a bar, one insert.
const STOCK: [string, string, number, number, number, string, number][] = [
  ["PLATE-6061-500", "6061-T6 plate 12 x 24 x 0.5", 96, 4, 10, "Lakeshore Metals", 5],
  ["PLATE-6061-250", "6061-T6 plate 12 x 24 x 0.25", 52, 4, 10, "Lakeshore Metals", 5],
  ["BAR-6061-150", "6061-T6 round bar 1.5 in", 74.88, 3, 8, "Lakeshore Metals", 5],
  ["BAR-316-100", "316 stainless round bar 1.0 in", 118.08, 0, 6, "Lakeshore Metals", 12],
  ["BAR-1018-075", "1018 steel square bar 0.75 in", 28.8, 3, 10, "Lakeshore Metals", 5],
  ["SHEET-CRS-14", "Cold-rolled steel sheet 14 ga, 48 x 96", 68, 6, 15, "Lakeshore Metals", 5],
  ["SHEET-304-16", "304 stainless sheet 16 ga, 48 x 96", 190, 2, 6, "Lakeshore Metals", 7],
  ["TUBE-STL-2X2", "Steel tube 2 x 2 x 0.120", 64.8, 4, 10, "Lakeshore Metals", 5],
  ["HELICOIL-1420", "Helicoil insert 1/4-20", 0.85, 200, 1000, "Kent Fastener Supply", 14],
  ["PEM-NUT-1032", "PEM nut 10-32", 0.12, 500, 2000, "Kent Fastener Supply", 5],
];

/**
 * Stock bought in one unit and used in another. Bar and tube are bought by the
 * 12 ft bar and the 20 ft length and kept by the inch, so a job takes what it
 * saws off; inserts and nuts are bought by the box and the bag and used one at
 * a time. `piece` says which of the two the figures in STOCK are for.
 */
const UNITS: Record<string, { uom: string; buy: string; holds: number; piece: "bought" | "stocked" }> = {
  "BAR-6061-150": { uom: "in", buy: "bar", holds: 144, piece: "bought" },
  "BAR-316-100": { uom: "in", buy: "bar", holds: 144, piece: "bought" },
  "BAR-1018-075": { uom: "in", buy: "bar", holds: 144, piece: "bought" },
  "TUBE-STL-2X2": { uom: "in", buy: "length", holds: 240, piece: "bought" },
  "HELICOIL-1420": { uom: "ea", buy: "box", holds: 100, piece: "stocked" },
  "PEM-NUT-1032": { uom: "ea", buy: "bag", holds: 500, piece: "stocked" },
};

/** A stock item in the unit it is kept in, and how it is bought. */
function kept(sku: string) {
  const [, name, cost, rp, rq] = STOCK.find((x) => x[0] === sku)!;
  const u = UNITS[sku];
  if (!u) return { name, uom: "ea", buy: null as string | null, holds: 1, cost, buyCost: cost, rp, rq };
  if (u.piece === "bought") return { name, uom: u.uom, buy: u.buy, holds: u.holds, cost: round4(cost / u.holds), buyCost: cost, rp: rp * u.holds, rq: rq * u.holds };
  return { name, uom: u.uom, buy: u.buy, holds: u.holds, cost, buyCost: round4(cost * u.holds), rp, rq };
}

/** How much of a stock item one part takes, in the unit the item is kept in: an even share of a plate, or the inches sawn off a bar. */
const perPart = (sku: string, q: { from?: number; per?: number }) => (q.from ? perFromOne(q.from, UNITS[sku]?.piece === "bought" ? UNITS[sku].holds : 1) : (q.per ?? 1));

// The heat each kind of material on the shelf at go-live came from.
const OPENING_HEAT: Record<string, string> = {
  "PLATE-6061-500": "H41207",
  "PLATE-6061-250": "H41388",
  "BAR-6061-150": "H40915",
  "BAR-1018-075": "H40662",
  "SHEET-CRS-14": "H42051",
  "SHEET-304-16": "H42240",
  "TUBE-STL-2X2": "H41733",
};

// Who runs each work center.
const OPERATOR: Record<string, string[]> = { SAW: ["Ken Albers"], MILL: ["Pat Nguyen", "Rosa Diaz"], LATHE: ["Ken Albers"], DEBURR: ["Sam Ortiz"], INSP: ["Sam Ortiz"], LASER: ["Jen Park"], BRAKE: ["Jen Park"], WELD: ["Mike Kowalski"] };

async function acct(db: DbOrTx, orgId: string, subtype: (typeof accounts.$inferSelect)["subtype"]) {
  const [a] = await db.select().from(accounts).where(and(eq(accounts.orgId, orgId), eq(accounts.subtype, subtype)));
  return a;
}

export async function seedJobShop(db: DbOrTx, u: DemoUsers) {
  const T = today();
  const org = await createOrg(db, { name: JOB_SHOP, ownerUserId: u.owner.id, overheadPct: OVERHEAD, taxRatePct: 0, businessType: "machining", modes: { sellOnline: true } });
  await db.insert(memberships).values([
    { orgId: org.id, userId: u.office.id, role: "office" },
    { orgId: org.id, userId: u.floor.id, role: "shop" },
  ]);
  const actor = { orgId: org.id, userId: u.owner.id };
  const [main] = await db.select().from(locations).where(and(eq(locations.orgId, org.id), eq(locations.code, "MAIN")));
  const [cash, equity] = await Promise.all([acct(db, org.id, "cash"), acct(db, org.id, "owner_equity")]);
  await postJournal(db, { orgId: org.id, date: addDays(T, -190), memo: "Opening cash balance", lines: [{ accountId: cash.id, debit: 110000, credit: 0 }, { accountId: equity.id, debit: 0, credit: 110000 }] });

  // Work centers: sign-up made the machine shop's; the fabrication side is added beside them, and the mills run two shifts.
  await db.insert(workCenters).values([
    { orgId: org.id, code: "LASER", name: "Fiber laser", hourlyRate: 125, capacityHoursPerDay: 8 },
    { orgId: org.id, code: "BRAKE", name: "Press brake", hourlyRate: 80, capacityHoursPerDay: 8 },
    { orgId: org.id, code: "WELD", name: "Welding", hourlyRate: 75, capacityHoursPerDay: 8 },
  ]);
  await db.update(workCenters).set({ name: "CNC mills (2)", capacityHoursPerDay: 16 }).where(and(eq(workCenters.orgId, org.id), eq(workCenters.code, "MILL")));
  const wc = Object.fromEntries((await db.select().from(workCenters).where(eq(workCenters.orgId, org.id))).map((w) => [w.code, w.id]));

  // People.
  const people: [string, string, number, string, string[], string | null][] = [
    ["Maria Castellano", "MAR", 0, "Management", [], u.owner.id],
    ["Dan Whitfield", "DAN", 32, "Estimating", ["estimating", "purchasing"], u.office.id],
    ["Pat Nguyen", "PAT", 31, "Machining", ["CNC mill", "first article"], u.floor.id],
    ["Rosa Diaz", "ROS", 34, "Machining", ["CNC mill", "programming"], null],
    ["Ken Albers", "KEN", 30, "Machining", ["lathe", "saw"], null],
    ["Mike Kowalski", "MIK", 32, "Fabrication", ["welding", "fit-up"], null],
    ["Jen Park", "JEN", 29, "Fabrication", ["laser", "press brake"], null],
    ["Sam Ortiz", "SAM", 30, "Quality", ["inspection", "deburr", "shipping"], null],
  ];
  const emp: Record<string, string> = {};
  for (const [name, badge, rate, department, skills, userId] of people) {
    const [e] = await db.insert(employees).values({ orgId: org.id, name, badge, hourlyRate: rate, department, skills, userId, shift: "Day" }).returning();
    emp[name] = e.id;
  }

  // Vendors.
  const vendorDefs: [string, number, number][] = [
    ["Lakeshore Metals", 30, 3],
    ["Kent Fastener Supply", 30, 5],
    ["Great Lakes Anodizing", 30, 5],
    ["Bay City Powder Coat", 30, 6],
    ["Mid-State Industrial Supply", 30, 3],
    ["Grand River Properties", 10, 1],
    ["West Michigan Power", 20, 1],
  ];
  const vend: Record<string, string> = {};
  let vn = 1;
  for (const [name, termsDays, leadTimeDays] of vendorDefs) {
    const [v] = await db
      .insert(vendors)
      .values({ orgId: org.id, code: `V-${String(vn++).padStart(3, "0")}`, name, termsDays, leadTimeDays, email: `orders@${name.toLowerCase().replace(/[^a-z]+/g, "")}.example.com`, address: { city: "Grand Rapids", state: "MI", country: "US" } })
      .returning();
    vend[name] = v.id;
  }

  // Customers who send the same parts again and again.
  const custDefs: [string, string, string, string, number, number, string][] = [
    ["Cobalt Robotics", "Grand Rapids", "MI", "49503", 30, 60000, "Robotics"],
    ["Tern Marine", "Holland", "MI", "49423", 30, 30000, "Marine"],
    ["Halvorsen Ag Equipment", "Zeeland", "MI", "49464", 45, 40000, "Agriculture"],
    ["Pinecrest Medical Devices", "Kalamazoo", "MI", "49007", 45, 50000, "Medical devices"],
    ["Lakeview Packaging Machinery", "Muskegon", "MI", "49440", 30, 35000, "Packaging machinery"],
    ["Brightwater Pumps", "Lansing", "MI", "48906", 30, 25000, "Pumps"],
  ];
  const cust: Record<string, string> = {};
  let cn = 1;
  for (const [name, city, state, zip, terms, limit, industry] of custDefs) {
    const [c] = await db
      .insert(customers)
      .values({
        orgId: org.id,
        code: `C-${String(cn++).padStart(3, "0")}`,
        name,
        termsDays: terms,
        creditLimit: limit,
        industry,
        salesRep: "Dan Whitfield",
        email: `purchasing@${name.toLowerCase().replace(/[^a-z]+/g, "")}.example.com`,
        phone: `(616) 555-0${between(100, 199)}`,
        billingAddress: { line1: `${between(100, 4800)} ${["Industrial Dr", "Commerce Ave", "Chicago Dr", "Byron Rd", "Leonard St"][cn % 5]}`, city, state, postalCode: zip, country: "US" },
      })
      .returning();
    cust[name] = c.id;
  }

  // Stock: plate and sheet by the piece; bar and tube by the inch, bought by the bar; hardware by the each, bought by the box. Material is kept by heat.
  const item: Record<string, string> = {};
  for (const [sku, , , rp, rq, vendorName, lead] of STOCK) {
    const k = kept(sku);
    const hardware = sku.startsWith("HELICOIL") || sku.startsWith("PEM");
    const [it] = await db
      .insert(items)
      .values({ orgId: org.id, sku, name: k.name, type: "buy", uom: k.uom, purchaseUom: k.buy, purchaseFactor: k.holds, trackLots: !hardware, category: hardware ? "Hardware" : "Material", standardCost: k.cost, lastCost: k.cost, reorderPoint: k.rp, reorderQty: k.rq, leadTimeDays: lead, preferredVendorId: vend[vendorName] })
      .returning();
    item[sku] = it.id;
    // The vendor's price is for the unit it sells: a bar, a box.
    await db.insert(vendorItems).values({ orgId: org.id, vendorId: vend[vendorName], itemId: it.id, vendorPartNo: `${vendorName.split(" ")[0].slice(0, 4).toUpperCase()}-${between(10000, 99999)}`, lastCost: k.buyCost, leadTimeDays: lead, minQty: 0, preferred: true });
    // A few weeks of stock to start from; the jobs buy the rest as they go. Material on the shelf at go-live went in under its heat number.
    const pieces = sku === "BAR-316-100" ? 0 : rp + Math.round(rq * 0.6);
    const opening = UNITS[sku]?.piece === "bought" ? pieces * k.holds : pieces;
    if (opening) {
      await moveStock(db, { orgId: org.id, userId: u.owner.id, itemId: it.id, locationId: main.id, qty: opening, unitCost: k.cost, type: "receipt", lotNumber: OPENING_HEAT[sku] ?? null, refType: "opening", memo: "Opening stock", date: addDays(T, -190), glEvent: "inventory.opening" });
      if (OPENING_HEAT[sku]) await db.update(lots).set({ vendorId: vend[vendorName] }).where(and(eq(lots.orgId, org.id), eq(lots.itemId, it.id), eq(lots.lotNumber, OPENING_HEAT[sku])));
    }
  }

  // The parts, numbered the way each customer numbers them, with the BOM and routing each was quoted from.
  const makePart = async (p: PartDef) => {
    const [it] = await db
      .insert(items)
      .values({ orgId: org.id, sku: p.sku, name: p.name, type: "make", uom: "ea", revision: p.rev, drawingNumber: p.customer ? p.sku : null, category: p.customer ? "Customer parts" : "Shop products", batchSize: p.batch, leadTimeDays: 14, soldOnline: false })
      .returning();
    item[p.sku] = it.id;
    const [rev] = await db.insert(bomRevisions).values({ orgId: org.id, itemId: it.id, rev: "A", status: "active" }).returning();
    await db.insert(bomLines).values(p.bom.map(([sku, q], i) => ({ orgId: org.id, bomRevisionId: rev.id, componentItemId: item[sku], qty: perPart(sku, q), position: (i + 1) * 10, notes: q.from ? (UNITS[sku]?.piece === "bought" ? `${q.from} parts from a ${kept(sku).holds} in ${kept(sku).buy}` : `${q.from} parts from one`) : null })));
    const [rt] = await db.insert(routings).values({ orgId: org.id, itemId: it.id, rev: "A", status: "active" }).returning();
    await db.insert(routingOperations).values(
      p.steps.map(([name, where, setup, run, outside], i) => ({
        orgId: org.id,
        routingId: rt.id,
        seq: (i + 1) * 10,
        name,
        workCenterId: where.startsWith("@") ? null : wc[where],
        setupHours: setup,
        runHoursPerUnit: round4(run / 60),
        outsideVendorId: where.startsWith("@") ? vend[where.slice(1)] : null,
        outsideCostPerUnit: outside ?? 0,
      })),
    );
    // List price about 32% over the cost of a usual run, to the cent.
    const cost = await refreshStandardCost(db, org.id, it.id, { overheadPct: OVERHEAD });
    await db.update(items).set({ salesPrice: round2(cost.total / 0.68) }).where(eq(items.id, it.id));
    // The customer's drawing, drawn when it is opened.
    if (p.customer) {
      const d = { company: p.customer, partNo: p.sku, rev: p.rev, title: p.name, material: kept(p.bom[0][0]).name.toUpperCase(), finish: p.steps.find((s) => s[1].startsWith("@"))?.[0].toUpperCase() ?? null };
      await db.insert(attachments).values({ orgId: org.id, entityType: "item", entityId: it.id, filename: `${p.sku}-${p.rev}.pdf`, mime: "application/pdf", size: 2400, storageKey: sampleDrawingKey(d), revision: p.rev, kind: "drawing", uploadedBy: u.office.id });
    }
  };
  for (const p of PARTS) await makePart(p);

  // --- How the work moves ------------------------------------------------------------------------

  /** Buy stock the job needs that the shelf cannot cover: received the day before, billed, paid when old enough. 316 bar is bought by the job. */
  const ensureStock = async (needs: { itemId: string; qty: number }[], date: string) => {
    for (const n of needs) {
      const def = STOCK.find(([sku]) => item[sku] === n.itemId);
      if (!def) continue;
      const have = await onHand(db, org.id, n.itemId);
      if (have >= n.qty - 1e-9) continue;
      const [sku, , , , , vendorName, lead] = def;
      const k = kept(sku);
      // Bought in whole bars and boxes: what the job is short, and a reorder quantity on top.
      const short = Math.ceil((n.qty - have) / k.holds - 1e-9);
      const qty = sku === "BAR-316-100" ? short : short + k.rq / k.holds;
      const ordered = addDays(date, -lead - 1);
      const po = await createPurchaseOrder(db, actor, { vendorId: vend[vendorName], orderDate: ordered, expectedDate: addDays(date, -1), lines: [{ itemId: n.itemId, qty, unitCost: k.buyCost }] });
      await setPoStatus(db, actor, po.id, "sent");
      const lines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
      await receivePurchaseOrder(db, actor, { poId: po.id, receivedAt: at(addDays(date, -1), 10), packingSlip: `PS-${between(10000, 99999)}`, lines: lines.map((l) => ({ poLineId: l.id, qty: Number(l.qty), locationId: main.id, lotNumber: sku.startsWith("HELICOIL") || sku.startsWith("PEM") ? null : `H${between(10000, 99999)}` })) });
      const bill = await createBillFromPo(db, actor, { poId: po.id, billDate: addDays(date, -1), vendorRef: `INV-${between(100000, 999999)}` });
      if (addDays(date, 29) < T) await payBill(db, actor, { billId: bill.id, amount: Number(bill.total), paidAt: addDays(date, 29), method: "ach", reference: `ACH ${between(1000, 9999)}` });
    }
  };

  /** A job's material: what it will issue, bought first if the shelf is short. */
  const stockFor = async (woId: string, date: string) => {
    const mats = await db.select().from(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, woId));
    await ensureStock(mats.map((m) => ({ itemId: m.itemId, qty: Number(m.qtyRequired) - Number(m.qtyIssued) })), date);
  };

  /** Hours on a step: the plan, give or take; the gripper plate's mill step runs over, as it always has. */
  const clocked = (sku: string, step: string, planned: number) => {
    const over = sku === "CR-4410" && step === "Mill complete" ? 1.14 + rnd() * 0.12 : 0.9 + rnd() * 0.2;
    return Number(Math.max(0.1, planned * over).toFixed(2));
  };

  /** Send an outside step to its vendor on a PO raised from the job; received back when `back` is given, billed and paid when old enough. */
  const sendOut = async (wo: typeof workOrders.$inferSelect, op: typeof workOrderOperations.$inferSelect, partSku: string, sent: string, back: string | null) => {
    if (!op.outsideVendorId) return;
    const po = await createPurchaseOrder(db, actor, {
      vendorId: op.outsideVendorId,
      orderDate: sent,
      expectedDate: addDays(sent, 5),
      workOrderId: wo.id,
      notes: `${op.name}, ${partSku}. Certificate of conformance with the parts.`,
      lines: [{ itemId: wo.itemId, description: `${op.name}: ${partSku}`, qty: Number(wo.qty), unitCost: Number(op.outsideCostPerUnit) }],
    });
    await setPoStatus(db, actor, po.id, "sent");
    if (!back) return;
    const lines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
    await receivePurchaseOrder(db, actor, { poId: po.id, receivedAt: at(back, 13), packingSlip: `C of C ${between(1000, 9999)}`, lines: lines.map((l) => ({ poLineId: l.id, qty: Number(l.qty), locationId: main.id })) });
    await db.update(workOrderOperations).set({ status: "complete", qtyComplete: wo.qty }).where(eq(workOrderOperations.id, op.id));
    const bill = await createBillFromPo(db, actor, { poId: po.id, billDate: back, vendorRef: `${between(20000, 29999)}` });
    if (addDays(back, 30) < T) await payBill(db, actor, { billId: bill.id, amount: Number(bill.total), paidAt: addDays(back, 30), method: "check", reference: `${between(3100, 3999)}` });
  };

  /** Run a released job through its steps: labour on each step up to `upTo` (all when not given), outside steps sent and back. */
  const runJob = async (wo: typeof workOrders.$inferSelect, partSku: string, start: string, opts: { upTo?: number; outsideBack?: boolean } = {}) => {
    const ops = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id)).orderBy(asc(workOrderOperations.seq));
    let day = start;
    for (const [i, op] of ops.entries()) {
      if (opts.upTo !== undefined && i >= opts.upTo) break;
      day = addDays(day, 1);
      if (op.outsideVendorId) {
        await sendOut(wo, op, partSku, day, opts.outsideBack === false ? null : addDays(day, 5));
        day = addDays(day, 5);
        continue;
      }
      const code = Object.entries(wc).find(([, id]) => id === op.workCenterId)?.[0] ?? "SAW";
      const who = OPERATOR[code] ?? ["Sam Ortiz"];
      const planned = Number(op.plannedSetupHours) + Number(op.plannedRunHours);
      await recordLabor(db, actor, { operationId: op.id, employeeId: emp[who[between(0, who.length - 1)]], hours: clocked(partSku, op.name, planned), qtyGood: Number(wo.qty), operationComplete: true });
    }
    return day;
  };

  const stats = { paid: 0, owed: 0, production: 0, confirmed: 0, draft: 0 };
  /** An order for a customer's part, taken as far as its age says: drafts, waiting, on the floor, shipped and owed, or paid. */
  const order = async (sku: string, customer: string, qty: number, age: number, po: string) => {
    const orderDate = addDays(T, -age);
    const promised = addDays(orderDate, 18);
    const [it] = await db.select().from(items).where(eq(items.id, item[sku]));
    const o = await createOrder(db, actor, { customerId: cust[customer], customerPo: po, orderDate, promisedDate: promised, salesRep: "Dan Whitfield", lines: [{ itemId: it.id, qty, unitPrice: Number(it.salesPrice) }] });
    if (age <= 3) {
      stats.draft++;
      return o;
    }
    await confirmOrder(db, actor, o.id, { overrideCredit: true });
    const [wo] = await createWorkOrdersForOrder(db, actor, o.id);
    if (age <= 8) {
      stats.confirmed++;
      return o;
    }
    const start = addDays(orderDate, 2);
    await stockFor(wo.id, start);
    await releaseWorkOrder(db, actor, wo.id);
    await issueAllMaterials(db, actor, wo.id, main.id);
    if (age <= 20) {
      // On the floor: older jobs are out at their outside step, newer ones on their first step.
      const ops = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, wo.id)).orderBy(asc(workOrderOperations.seq));
      const outsideAt = ops.findIndex((x) => x.outsideVendorId);
      await runJob(wo, sku, start, age >= 14 && outsideAt > 0 ? { upTo: outsideAt + 1, outsideBack: false } : { upTo: 1 });
      stats.production++;
      return o;
    }
    const done = await runJob(wo, sku, start);
    await completeWorkOrder(db, actor, { workOrderId: wo.id, qtyGood: qty, qtyScrap: 0, locationId: main.id, overheadPct: OVERHEAD });
    const shipDate = rnd() < 0.15 ? addDays(promised, between(1, 4)) : addDays(done < promised ? promised : done, -between(0, 2));
    const shipped = shipDate >= T ? addDays(T, -1) : shipDate;
    const sh = await shipOrderInFull(db, actor, o.id, main.id, { carrier: ["UPS Ground", "Our truck", "Customer pickup"][between(0, 2)], tracking: null, shippedAt: at(shipped, 14), packages: between(1, 3) });
    const inv = await createInvoiceFromShipment(db, actor, { shipmentId: sh.id, issueDate: shipped, taxRatePct: 0 });
    // Halvorsen paid in a month until about four months ago; lately it takes nearer two.
    const slow = customer === "Halvorsen Ag Equipment" && shipped > addDays(T, -120);
    const paidOn = addDays(shipped, slow ? between(54, 60) : between(24, 34));
    if (paidOn < T) {
      await recordCustomerPayment(db, actor, { invoiceId: inv.id, amount: Number(inv.total), paidAt: paidOn, method: customer === "Cobalt Robotics" ? "ach" : "check", reference: `${between(10000, 99999)}` });
      stats.paid++;
    } else stats.owed++;
    return o;
  };

  // Repeat orders, oldest first: part, customer, quantity, every so many days, starting this many days ago.
  const cadence: [string, string, number, number, number][] = [
    ["CR-4410", "Cobalt Robotics", 50, 21, 157],
    ["CR-4415", "Cobalt Robotics", 100, 28, 152],
    ["HAG-1030", "Halvorsen Ag Equipment", 20, 14, 176],
    ["PM-118", "Pinecrest Medical Devices", 40, 30, 138],
    ["LPM-220", "Lakeview Packaging Machinery", 30, 25, 141],
    ["BW-7702", "Brightwater Pumps", 25, 35, 154],
  ];
  const plan: [number, string, string, number][] = [];
  for (const [sku, customer, qty, every, from] of cadence) for (let age = from; age >= 2; age -= every) plan.push([age, sku, customer, qty]);
  // Cobalt's next finger jaws, typed in this morning and not confirmed yet.
  plan.push([2, "CR-4415", "Cobalt Robotics", 100]);
  plan.sort((a, b) => b[0] - a[0]);
  const poPrefix: Record<string, string> = { "Cobalt Robotics": "CR", "Halvorsen Ag Equipment": "HAG", "Pinecrest Medical Devices": "PMD", "Lakeview Packaging Machinery": "LPM", "Brightwater Pumps": "BWP", "Tern Marine": "TM" };
  let poNo = 4100;
  for (const [age, sku, customer, qty] of plan) await order(sku, customer, qty, age, `${poPrefix[customer]}-${poNo++}`);

  // --- A part the shop had never made: quoted from the customer's drawing, won, now a repeat part ---------------

  const estimateOf = (bom: Bom, steps: Step[]): Estimate => ({
    material: bom.map(([sku, q]) => {
      const k = kept(sku);
      // Estimated the way it is said: so many parts from a plate, a sheet or a bar.
      return { itemId: item[sku], description: k.name, uom: k.uom, unitCost: k.cost, per: perPart(sku, q), fromOne: q.from ?? null };
    }),
    steps: steps.map(([name, where, setup, run, outside]) => ({ name, workCenterId: where.startsWith("@") ? null : wc[where], setupHours: setup, runMinutes: run, vendorId: where.startsWith("@") ? vend[where.slice(1)] : null, outsideCost: outside ?? 0 })),
  });
  const quoteDrawing = async (lineId: string, d: { company: string; partNo: string; rev: string; title: string; material: string; finish: string | null }) =>
    db.insert(attachments).values({ orgId: org.id, entityType: "quote-line", entityId: lineId, filename: `${d.partNo}-${d.rev}.pdf`, mime: "application/pdf", size: 2400, storageKey: sampleDrawingKey(d), revision: d.rev, kind: "drawing", uploadedBy: u.office.id });
  const tern = { bom: [["SHEET-304-16", { from: 40 }]] as Bom, steps: [["Laser cut", "LASER", 0.3, 1.5], ["Form", "BRAKE", 0.5, 2.5], ["Weld tab", "WELD", 0.5, 6], ["Passivate", "@Great Lakes Anodizing", 0, 0, 1.5], ["Inspect", "INSP", 0.2, 1]] as Step[] };
  const firstQuote = await createQuote(db, actor, {
    customerId: cust["Tern Marine"],
    quoteDate: addDays(T, -84),
    validUntil: addDays(T, -54),
    customerRfq: "TM-RFQ-0412",
    contactName: "Erik Lund",
    lines: [{ description: "Cleat bracket, stainless", partNo: "TM-3301", revision: "B", qty: 25, marginPct: 32, leadTimeDays: 15, estimate: estimateOf(tern.bom, tern.steps), breaks: [{ qty: 50 }] }],
  });
  await quoteDrawing(firstQuote.lines[0].id, { company: "Tern Marine", partNo: "TM-3301", rev: "B", title: "Cleat bracket, stainless", material: "304 STAINLESS 16 GA", finish: "PASSIVATE" });
  await db.update(quotes).set({ status: "sent" }).where(eq(quotes.id, firstQuote.id));
  const won = await winQuote(db, actor, firstQuote.id, { customerPo: "TM-4471" });
  // Won the week it was sent: the order and its job are dated then.
  const wonOn = addDays(T, -80);
  await db.update(salesOrders).set({ orderDate: wonOn, promisedDate: addDays(wonOn, 15) }).where(eq(salesOrders.id, won.order.id));
  await db.update(salesOrderLines).set({ promisedDate: addDays(wonOn, 15) }).where(eq(salesOrderLines.orderId, won.order.id));
  item["TM-3301"] = (await db.select({ id: items.id }).from(items).where(and(eq(items.orgId, org.id), eq(items.sku, "TM-3301"))))[0].id;
  {
    const [wo] = won.jobs;
    await db.update(workOrders).set({ dueDate: addDays(wonOn, 15) }).where(eq(workOrders.id, wo.id));
    await stockFor(wo.id, addDays(wonOn, 2));
    await releaseWorkOrder(db, actor, wo.id);
    await issueAllMaterials(db, actor, wo.id, main.id);
    const fresh = (await db.select().from(workOrders).where(eq(workOrders.id, wo.id)))[0];
    await runJob(fresh, "TM-3301", addDays(wonOn, 2));
    await completeWorkOrder(db, actor, { workOrderId: wo.id, qtyGood: 25, qtyScrap: 0, locationId: main.id, overheadPct: OVERHEAD });
    const sh = await shipOrderInFull(db, actor, won.order.id, main.id, { carrier: "Our truck", tracking: null, shippedAt: at(addDays(wonOn, 14), 14), packages: 1 });
    const inv = await createInvoiceFromShipment(db, actor, { shipmentId: sh.id, issueDate: addDays(wonOn, 14), taxRatePct: 0 });
    await recordCustomerPayment(db, actor, { invoiceId: inv.id, amount: Number(inv.total), paidAt: addDays(wonOn, 41), method: "check", reference: "20887" });
    stats.paid++;
  }
  // Tern has reordered since.
  for (const [age, qty] of [[50, 25], [19, 50]] as [number, number][]) await order("TM-3301", "Tern Marine", qty, age, `TM-${poNo++}`);

  // --- Made to stock: the shop's own products, ready for the order page ----------------------------------------
  for (const [sku, qty, age] of [["SJ-6-AL", 40, 70], ["TSN-12", 50, 66], ["FP-1218", 6, 58], ["SJ-6-AL", 40, 24]] as [string, number, number][]) {
    const wo = await createWorkOrder(db, actor, { itemId: item[sku], qty, dueDate: addDays(T, -age + 7), notes: "For stock" });
    await stockFor(wo.id, addDays(T, -age));
    await releaseWorkOrder(db, actor, wo.id);
    await issueAllMaterials(db, actor, wo.id, main.id);
    const fresh = (await db.select().from(workOrders).where(eq(workOrders.id, wo.id)))[0];
    await runJob(fresh, sku, addDays(T, -age));
    await completeWorkOrder(db, actor, { workOrderId: wo.id, qtyGood: qty, qtyScrap: 0, locationId: main.id, overheadPct: OVERHEAD });
  }
  await db.update(items).set({ soldOnline: true }).where(inArray(items.id, PARTS.filter((p) => p.web).map((p) => item[p.sku])));

  // --- Quality: a scrapped batch found in process, and parts back from the anodizer the wrong color -----------------
  const finished = (sku: string) => db.select().from(workOrders).where(and(eq(workOrders.orgId, org.id), eq(workOrders.itemId, item[sku]), eq(workOrders.status, "complete"))).orderBy(asc(workOrders.createdAt));
  const [scrapped] = await finished("CR-4410");
  const tinted = (await finished("PM-118")).at(-1);
  const stdOf = async (sku: string) => Number((await db.select({ c: items.standardCost }).from(items).where(eq(items.id, item[sku])))[0].c);
  if (scrapped) {
    await db.insert(ncrs).values({
      orgId: org.id,
      number: await nextNumber(db, org.id, "ncr"),
      source: "in_process",
      itemId: item["CR-4410"],
      workOrderId: scrapped.id,
      qty: 3,
      description: "Bore position 0.006 out on 3 pieces after the fixture shifted mid-run.",
      disposition: "scrap",
      status: "closed",
      openedBy: u.floor.id,
      rootCause: "Worn locating pin in the mill fixture.",
      containment: "Pin replaced; the rest of the lot checked 100%; first article re-done.",
      cost: round2(3 * (await stdOf("CR-4410"))),
      closedAt: at(addDays(T, -120), 16),
    });
  }
  await db.insert(ncrs).values({
    orgId: org.id,
    number: await nextNumber(db, org.id, "ncr"),
    source: "customer",
    itemId: item["PM-118"],
    vendorId: vend["Great Lakes Anodizing"],
    workOrderId: tinted?.id ?? null,
    qty: 8,
    description: "Pinecrest found 8 housings with a bronze tint; the drawing calls for clear Type II anodize.",
    disposition: "return_to_vendor",
    status: "open",
    openedBy: u.office.id,
    customerRef: "PMD-RMA-0915",
    containment: "Parts back from the customer and held in quarantine; the anodizer will strip and redo them at its cost.",
  });

  // --- Quotes out now ------------------------------------------------------------------------------------------------
  // Lakeview sends its usual guard panel and a door it has never ordered: a repeat part and a new one, at two quantities.
  const door = { bom: [["SHEET-CRS-14", { from: 4 }], ["PEM-NUT-1032", { per: 8 }]] as Bom, steps: [["Laser cut", "LASER", 0.3, 6], ["Form", "BRAKE", 0.5, 5], ["Weld hinge tabs", "WELD", 0.5, 10], ["Powder coat safety yellow", "@Bay City Powder Coat", 0, 0, 11], ["Inspect", "INSP", 0.2, 1.5]] as Step[] };
  const [lpm] = await db.select().from(items).where(eq(items.id, item["LPM-220"]));
  const out = await createQuote(db, actor, {
    customerId: cust["Lakeview Packaging Machinery"],
    quoteDate: addDays(T, -2),
    validUntil: addDays(T, 28),
    customerRfq: "LPM-RFQ-2231",
    contactName: "Dana Reyes",
    lines: [
      { itemId: lpm.id, description: lpm.name, qty: 60, marginPct: 32, leadTimeDays: 14 },
      { description: "Hinged guard door", partNo: "LPM-260", revision: "A", qty: 10, marginPct: 35, leadTimeDays: 21, estimate: estimateOf(door.bom, door.steps), breaks: [{ qty: 25 }] },
    ],
  });
  await quoteDrawing(out.lines[1].id, { company: "Lakeview Packaging Machinery", partNo: "LPM-260", rev: "A", title: "Hinged guard door", material: "CRS 14 GA", finish: "POWDER COAT SAFETY YELLOW" });
  await db.update(quotes).set({ status: "sent" }).where(eq(quotes.id, out.id));
  // A shaft quoted against a screw-machine shop, and lost on price.
  const shaft = { bom: [["BAR-316-100", { from: 12 }]] as Bom, steps: [["Saw blanks", "SAW", 0.25, 1.5], ["Turn", "LATHE", 1.5, 11], ["Passivate", "@Great Lakes Anodizing", 0, 0, 2.25], ["Inspect", "INSP", 0.3, 1.5]] as Step[] };
  const lost = await createQuote(db, actor, {
    customerId: cust["Brightwater Pumps"],
    quoteDate: addDays(T, -44),
    validUntil: addDays(T, -14),
    customerRfq: "BWP-RFQ-118",
    lines: [{ description: "Impeller shaft, 316", partNo: "BW-7710", revision: "A", qty: 200, marginPct: 30, leadTimeDays: 21, estimate: estimateOf(shaft.bom, shaft.steps), breaks: [{ qty: 500 }] }],
  });
  await db.update(quotes).set({ status: "lost", lostReason: "Price: a bar-fed screw machine shop quoted 30% less at 500." }).where(eq(quotes.id, lost.id));

  // --- Leads and things to chase ---------------------------------------------------------------------------------------
  await db.insert(leads).values([
    { orgId: org.id, company: "Tern Marine", customerId: cust["Tern Marine"], contactName: "Erik Lund", email: "purchasing@ternmarine.example.com", source: "repeat customer", stage: "new", estimatedValue: 5200, nextAction: "Quote TM-3410 rev A at 10 and 25, and 50 more TM-3301", nextActionAt: soon(20), ownerId: u.office.id, notes: "RFQ by email with the TM-3410 drawing. Wants a price this week." },
    { orgId: org.id, company: "Northpoint Automation", contactName: "Ava Brandt", email: "ava@northpointautomation.example.com", source: "trade_show", stage: "contacted", estimatedValue: 18000, nextAction: "Send the capability list and quote their sample bracket", nextActionAt: soon(52), ownerId: u.office.id },
    { orgId: org.id, company: "Riverbend Brewing Systems", contactName: "Luke Harmon", source: "referral", stage: "new", estimatedValue: 9000, ownerId: u.owner.id },
  ]);
  await db.insert(activities).values([
    { orgId: org.id, partyType: "customer", partyId: cust["Halvorsen Ag Equipment"], type: "call", summary: "Two invoices past terms: ask accounts payable when to expect them", userId: u.office.id, dueAt: soon(2) },
    { orgId: org.id, partyType: "vendor", partyId: vend["Great Lakes Anodizing"], type: "call", summary: "Bronze tint on the PM-118 housings: confirm they strip and redo this week", userId: u.owner.id, dueAt: soon(-3) },
  ]);

  // --- Overheads and payroll -------------------------------------------------------------------------------------------
  for (const m of [125, 95, 65, 35, 5]) {
    const rent = await createExpenseBill(db, actor, { vendorId: vend["Grand River Properties"], billDate: addDays(T, -m), description: "Shop rent, 9,000 sq ft", amount: 4800 });
    if (m > 10) await payBill(db, actor, { billId: rent.id, amount: 4800, paidAt: addDays(T, -m + 3), method: "check", reference: `${between(2200, 2299)}` });
  }
  for (const m of [110, 80, 50, 20]) {
    const p = await createExpenseBill(db, actor, { vendorId: vend["West Michigan Power"], billDate: addDays(T, -m), description: "Electric, three-phase", amount: between(1300, 1700) });
    if (m > 25) await payBill(db, actor, { billId: p.id, amount: Number(p.total), paidAt: addDays(T, -m + 15), method: "ach" });
  }
  for (const m of [100, 60, 26, 9]) {
    const t = await createExpenseBill(db, actor, { vendorId: vend["Mid-State Industrial Supply"], billDate: addDays(T, -m), description: "Carbide inserts, end mills and saw blades", amount: between(700, 1100) });
    if (m > 30) await payBill(db, actor, { billId: t.id, amount: Number(t.total), paidAt: addDays(T, -m + 28), method: "ach" });
  }
  const [payrollAcct] = await Promise.all([acct(db, org.id, "payroll_expense")]);
  for (let d = 154; d >= 0; d -= 14) await postJournal(db, { orgId: org.id, date: addDays(T, -d), memo: "Payroll, two weeks (office)", lines: [{ accountId: payrollAcct.id, debit: 2800, credit: 0 }, { accountId: cash.id, debit: 0, credit: 2800 }] });

  const [o] = await db.select({ s: orgs.settings }).from(orgs).where(eq(orgs.id, org.id));
  const settings: OrgSettings = {
    ...(o?.s ?? {}),
    overReceiptPct: 5,
    defaultMarginPct: 32,
    company: { legalName: "Millbrook Machine & Fab LLC", address: { line1: "2150 Chicago Dr SW", city: "Grand Rapids", state: "MI", postalCode: "49519", country: "US" }, phone: "(616) 555-0137", email: "quotes@millbrookmachine.example.com", website: "millbrookmachine.example.com" },
    documents: {
      quoteTerms: "Prices valid 30 days. Lead time from receipt of PO and approved drawing. Material certs and a certificate of conformance ship with every order.",
      poTerms: "Certificate of conformance required with each shipment. Quote our PO and job number on all paperwork.",
      invoiceTerms: "1.5% per month on balances past due.",
    },
  };
  await db.update(orgs).set({ settings }).where(eq(orgs.id, org.id));
  console.log(`Seeded ${JOB_SHOP}:`, stats);
  return org;
}
