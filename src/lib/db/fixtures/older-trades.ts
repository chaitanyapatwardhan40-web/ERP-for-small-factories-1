/**
 * Two companies of the trades Kitwise was sold to before it was made for
 * shops: a wholesaler and an electrical contractor. They were sample
 * companies until checkpoint 10 and are now test fixtures only: the parts of
 * the system they use (backorders, price lists, projects, timesheets) are
 * still there for the companies that use them, and these keep them tested.
 * Not part of the demo.
 *
 * Like the samples, everything goes through the services the app uses, so
 * each company's stock, projects and books agree by construction.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "../index";
import {
  accounts,
  activities,
  customerAddresses,
  customerPrices,
  customers,
  employeeTrainings,
  employees,
  items,
  leads,
  locations,
  memberships,
  orgs,
  projects,
  purchaseOrderLines,
  quotes,
  salesOrderLines,
  users,
  vendorItems,
  vendors,
  type OrgSettings,
} from "../schema";
import { createOrg } from "@/modules/platform/service";
import { moveStock } from "@/modules/inventory/service";
import { postJournal } from "@/modules/books/service";
import { createBillFromPo, createExpenseBill, createPurchaseOrder, payBill, receivePurchaseOrder, setPoStatus } from "@/modules/purchasing/service";
import { confirmOrder, createOrder, createQuote } from "@/modules/sales/service";
import { createInvoiceFromShipment, createShipment, recordCustomerPayment, shipOrderInFull, shipShipment } from "@/modules/shipping/service";
import { addExpense, createProject, invoiceProject, logTime, projectFromQuote, setProjectStatus } from "@/modules/projects/service";
import { addDays, today } from "@/lib/money";
import type { DemoUsers } from "../seed";

export type { DemoUsers };

// Deterministic, and separate from the first company's sequence so adding data here never changes it.
let seed = 7;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rnd() * arr.length)];
const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const r2 = (n: number) => Math.round(n * 100) / 100;
const at = (iso: string, hour = 15) => new Date(`${iso}T${String(hour).padStart(2, "0")}:00:00`);
const dayOfWeek = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const isWeekday = (iso: string) => dayOfWeek(iso) !== 0 && dayOfWeek(iso) !== 6;
const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000);

async function acct(db: DbOrTx, orgId: string, subtype: (typeof accounts.$inferSelect)["subtype"]) {
  const [a] = await db.select().from(accounts).where(and(eq(accounts.orgId, orgId), eq(accounts.subtype, subtype)));
  return a;
}

async function openingCash(db: DbOrTx, orgId: string, amount: number, date: string) {
  const [cash, equity] = await Promise.all([acct(db, orgId, "cash"), acct(db, orgId, "owner_equity")]);
  await postJournal(db, { orgId, date, memo: "Opening cash balance", lines: [{ accountId: cash.id, debit: amount, credit: 0 }, { accountId: equity.id, debit: 0, credit: amount }] });
}

async function payroll(db: DbOrTx, orgId: string, date: string, amount: number) {
  const [cash, pay] = await Promise.all([acct(db, orgId, "cash"), acct(db, orgId, "payroll_expense")]);
  await postJournal(db, { orgId, date, memo: "Payroll, two weeks", lines: [{ accountId: pay.id, debit: r2(amount), credit: 0 }, { accountId: cash.id, debit: 0, credit: r2(amount) }] });
}

async function patchSettings(db: DbOrTx, orgId: string, patch: Partial<OrgSettings>) {
  const [o] = await db.select({ s: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  await db.update(orgs).set({ settings: { ...(o?.s ?? {}), ...patch } }).where(eq(orgs.id, orgId));
}

async function newCompany(db: DbOrTx, u: DemoUsers, name: string, businessType: "wholesaler" | "services", taxRatePct = 0) {
  const org = await createOrg(db, { name, ownerUserId: u.owner.id, overheadPct: 0, taxRatePct, businessType });
  await db.insert(memberships).values([
    { orgId: org.id, userId: u.office.id, role: "office" },
    { orgId: org.id, userId: u.floor.id, role: "shop" },
  ]);
  const [main] = await db.select().from(locations).where(and(eq(locations.orgId, org.id), eq(locations.code, "MAIN")));
  return { org, main, actor: { orgId: org.id, userId: u.owner.id } };
}

async function addVendors(db: DbOrTx, orgId: string, defs: [string, number, number][]) {
  const out: Record<string, string> = {};
  let n = 1;
  for (const [name, termsDays, leadTimeDays] of defs) {
    const [v] = await db
      .insert(vendors)
      .values({ orgId, code: `V-${String(n++).padStart(3, "0")}`, name, termsDays, leadTimeDays, email: `orders@${name.toLowerCase().replace(/[^a-z]+/g, "")}.example.com` })
      .returning();
    out[name] = v.id;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// 1. Wholesaler: buys and resells from stock.
// ---------------------------------------------------------------------------------------------

export async function seedWholesaler(db: DbOrTx, u: DemoUsers) {
  const { org, main, actor } = await newCompany(db, u, "Tidewater Restaurant Supply", "wholesaler", 0);
  const T = today();
  await openingCash(db, org.id, 60000, addDays(T, -125));

  const vend = await addVendors(db, org.id, [
    ["Pacific Paper & Packaging", 30, 5],
    ["Coastal Disposables", 15, 5],
    ["Summit Smallwares", 30, 10],
    ["ClearView Glass Co", 45, 14],
    ["Ironwood Cutlery", 30, 12],
    ["Brightside Cleaning Supply", 30, 4],
    ["Dockside Freight Lines", 15, 1],
    ["Harbor Point Realty", 10, 1],
    ["Metro Power & Light", 20, 1],
  ]);

  // sku, name, category, cost, price, reorder point, reorder qty, vendor
  const P: [string, string, string, number, number, number, number, string][] = [
    ["CUP-HOT-12", "Hot cup 12 oz, case of 1000", "Disposables", 62, 96, 30, 80, "Pacific Paper & Packaging"],
    ["CUP-HOT-16", "Hot cup 16 oz, case of 1000", "Disposables", 71, 109, 25, 70, "Pacific Paper & Packaging"],
    ["LID-HOT", "Dome lid for hot cups, case of 1000", "Disposables", 38, 59, 35, 90, "Pacific Paper & Packaging"],
    ["CUP-COLD-16", "Cold cup 16 oz PET, case of 1000", "Disposables", 84, 128, 20, 60, "Pacific Paper & Packaging"],
    ["NAPKIN-DISP", "Dispenser napkins, case of 6000", "Disposables", 34, 52, 30, 80, "Pacific Paper & Packaging"],
    ["TOGO-CLAM-9", "Clamshell container 9 in, case of 200", "Disposables", 41, 64, 25, 70, "Coastal Disposables"],
    ["TOGO-BOWL-24", "Soup bowl 24 oz with lid, case of 250", "Disposables", 46, 72, 20, 60, "Coastal Disposables"],
    ["BAG-KRAFT-HDL", "Kraft handle bag, case of 250", "Disposables", 39, 61, 20, 60, "Coastal Disposables"],
    ["FILM-CLING-18", "Cling film 18 in x 2000 ft", "Disposables", 17.5, 28, 30, 72, "Coastal Disposables"],
    ["PAN-HOTEL-FULL", "Steam table pan, full size 2.5 in", "Smallwares", 9.8, 16.5, 50, 120, "Summit Smallwares"],
    ["PAN-HOTEL-HALF", "Steam table pan, half size 2.5 in", "Smallwares", 6.4, 10.9, 60, 150, "Summit Smallwares"],
    ["PAN-SHEET-HALF", "Sheet pan, half size aluminum", "Smallwares", 7.2, 12.5, 60, 150, "Summit Smallwares"],
    ["TONG-12", "Utility tongs 12 in", "Smallwares", 2.9, 5.5, 60, 180, "Summit Smallwares"],
    ["LADLE-6OZ", "Ladle 6 oz", "Smallwares", 3.4, 6.25, 50, 140, "Summit Smallwares"],
    ["BOARD-CUT-18", "Cutting board 18 x 24, white", "Smallwares", 14.5, 24, 40, 100, "Summit Smallwares"],
    ["THERMO-DIG", "Digital probe thermometer", "Smallwares", 11, 19.5, 40, 100, "Summit Smallwares"],
    ["SQUEEZE-12", "Squeeze bottle 12 oz, pack of 6", "Smallwares", 5.2, 9.5, 50, 120, "Summit Smallwares"],
    ["GLS-PINT-16", "Pint glass 16 oz, case of 24", "Glassware", 26, 42, 30, 80, "ClearView Glass Co"],
    ["GLS-ROCKS-10", "Rocks glass 10 oz, case of 24", "Glassware", 29, 47, 25, 60, "ClearView Glass Co"],
    ["GLS-WINE-12", "Wine glass 12 oz, case of 12", "Glassware", 31, 52, 25, 60, "ClearView Glass Co"],
    ["MUG-DINER-10", "Diner mug 10 oz, case of 24", "Glassware", 44, 69, 20, 50, "ClearView Glass Co"],
    ["KNF-CHEF-8", "Chef knife 8 in", "Cutlery", 18, 32, 30, 80, "Ironwood Cutlery"],
    ["KNF-PARE-35", "Paring knife 3.5 in", "Cutlery", 5.5, 10.5, 40, 100, "Ironwood Cutlery"],
    ["FLT-FORK-DZ", "Dinner fork, dozen", "Cutlery", 7.8, 13.5, 50, 140, "Ironwood Cutlery"],
    ["FLT-KNIFE-DZ", "Dinner knife, dozen", "Cutlery", 9.6, 16.5, 50, 140, "Ironwood Cutlery"],
    ["GLOVE-NIT-M", "Nitrile gloves M, case of 1000", "Cleaning", 48, 74, 25, 60, "Brightside Cleaning Supply"],
    ["SANI-QUAT-GAL", "Quat sanitizer, 1 gal", "Cleaning", 12.4, 21, 35, 90, "Brightside Cleaning Supply"],
    ["DEGREASER-GAL", "Kitchen degreaser, 1 gal", "Cleaning", 10.8, 18.5, 30, 72, "Brightside Cleaning Supply"],
    ["TOWEL-BAR-DZ", "Bar towels, dozen", "Cleaning", 8.9, 15, 40, 100, "Brightside Cleaning Supply"],
    ["SOAP-DISH-GAL", "Dish detergent, 1 gal", "Cleaning", 9.2, 15.5, 35, 90, "Brightside Cleaning Supply"],
  ];
  const item: Record<string, string> = {};
  const def: Record<string, (typeof P)[number]> = {};
  const stock: Record<string, number> = {};
  let barcode = 840010100000;
  for (const row of P) {
    const [sku, name, category, cost, price, rp, rq, vendorName] = row;
    const [it] = await db
      .insert(items)
      .values({ orgId: org.id, sku, name, type: "buy", uom: name.includes("case of") ? "case" : "ea", category, standardCost: cost, lastCost: cost, salesPrice: price, reorderPoint: rp, reorderQty: rq, safetyStock: Math.round(rp / 2), leadTimeDays: 7, preferredVendorId: vend[vendorName], barcode: String(barcode++) })
      .returning();
    item[sku] = it.id;
    def[sku] = row;
    await db.insert(vendorItems).values({ orgId: org.id, vendorId: vend[vendorName], itemId: it.id, vendorPartNo: `${vendorName.split(" ")[0].slice(0, 3).toUpperCase()}-${between(1000, 9999)}`, lastCost: cost, minQty: Math.max(1, Math.round(rq / 4)), leadTimeDays: 7, preferred: true });
    const qty = rp + Math.round(rq * (0.6 + rnd()));
    stock[sku] = qty;
    await moveStock(db, { orgId: org.id, userId: u.owner.id, itemId: it.id, locationId: main.id, qty, unitCost: cost, type: "receipt", refType: "opening", memo: "Opening stock", date: addDays(T, -125), glEvent: "inventory.opening" });
  }

  // name, city, state, terms, credit limit, discount %, industry
  const C: [string, string, string, number, number, number, string][] = [
    ["Blue Heron Bistro", "Savannah", "GA", 30, 20000, 0, "Restaurant"],
    ["Saltmarsh Oyster Bar", "Tybee Island", "GA", 30, 25000, 0, "Restaurant"],
    ["Corner Table Cafe", "Savannah", "GA", 15, 12000, 0, "Cafe"],
    ["The Gantry Hotel", "Savannah", "GA", 45, 80000, 5, "Hotel"],
    ["Pine & Pour Coffee", "Pooler", "GA", 15, 12000, 0, "Cafe"],
    ["Lowcountry Catering Co", "Bluffton", "SC", 30, 40000, 3, "Catering"],
    ["Dockside Diner", "Savannah", "GA", 30, 15000, 0, "Restaurant"],
    ["Mariner's Brewing Taproom", "Savannah", "GA", 30, 25000, 0, "Brewery"],
    ["Juniper Street Bakery", "Richmond Hill", "GA", 15, 12000, 0, "Bakery"],
    ["St. Brendan's School Kitchen", "Savannah", "GA", 30, 20000, 0, "School"],
    ["Fresh Fork Meal Prep", "Hinesville", "GA", 30, 15000, 0, "Meal prep"],
    ["Old Mill Pizza", "Statesboro", "GA", 15, 5000, 0, "Restaurant"],
  ];
  // Savannah gets one of its own codes; the towns around it have theirs.
  // (The Savannah code is drawn for every customer so the rest of the sample stays the same.)
  const ZIP: Record<string, string> = { "Tybee Island": "31328", Pooler: "31322", Bluffton: "29910", "Richmond Hill": "31324", Hinesville: "31313", Statesboro: "30458" };
  const zipFor = (city: string, savannah: string) => ZIP[city] ?? savannah;
  const cust: Record<string, string> = {};
  let cn = 1;
  for (const [name, city, state, terms, limit, disc, industry] of C) {
    const [c] = await db
      .insert(customers)
      .values({
        orgId: org.id,
        code: `C-${String(cn++).padStart(3, "0")}`,
        name,
        termsDays: terms,
        creditLimit: limit,
        discountPct: disc,
        industry,
        salesRep: "Dan Whitfield",
        shipVia: "Our truck",
        taxExempt: name.startsWith("St. Brendan"),
        creditHold: name === "Old Mill Pizza",
        email: `kitchen@${name.toLowerCase().replace(/[^a-z]+/g, "")}.example.com`,
        phone: `(912) 555-0${between(100, 199)}`,
        billingAddress: { line1: `${between(100, 2400)} ${pick(["Bay St", "Abercorn St", "Bull St", "River Rd", "Victory Dr"])}`, city, state, postalCode: zipFor(city, String(between(31401, 31419))), country: "US" },
      })
      .returning();
    cust[name] = c.id;
  }
  await db.insert(customerAddresses).values([
    { orgId: org.id, customerId: cust["The Gantry Hotel"], label: "Banquet kitchen, loading dock B", address: { line1: "12 W Harbor Walk", city: "Savannah", state: "GA", postalCode: "31401", country: "US" }, isDefault: false },
    { orgId: org.id, customerId: cust["Lowcountry Catering Co"], label: "Commissary", address: { line1: "88 Okatie Center Blvd", city: "Bluffton", state: "SC", postalCode: "29909", country: "US" }, isDefault: false },
  ]);
  // Quantity breaks for everyone, and contract prices for the hotel.
  await db.insert(customerPrices).values([
    { orgId: org.id, customerId: null, itemId: item["CUP-HOT-12"], minQty: 10, unitPrice: 89 },
    { orgId: org.id, customerId: null, itemId: item["CUP-HOT-16"], minQty: 10, unitPrice: 101 },
    { orgId: org.id, customerId: null, itemId: item["LID-HOT"], minQty: 10, unitPrice: 54 },
    { orgId: org.id, customerId: null, itemId: item["NAPKIN-DISP"], minQty: 12, unitPrice: 47.5 },
    { orgId: org.id, customerId: cust["The Gantry Hotel"], itemId: item["GLS-WINE-12"], minQty: 0, unitPrice: 46 },
    { orgId: org.id, customerId: cust["The Gantry Hotel"], itemId: item["GLS-ROCKS-10"], minQty: 0, unitPrice: 42 },
    { orgId: org.id, customerId: cust["The Gantry Hotel"], itemId: item["FLT-FORK-DZ"], minQty: 20, unitPrice: 11.9 },
  ]);

  await db.insert(employees).values([
    { orgId: org.id, name: "Maria Castellano", badge: "MAR", hourlyRate: 0, department: "Management", userId: u.owner.id },
    { orgId: org.id, name: "Dan Whitfield", badge: "DAN", hourlyRate: 29, department: "Inside sales", userId: u.office.id },
    { orgId: org.id, name: "Pat Nguyen", badge: "PAT", hourlyRate: 24, department: "Warehouse", shift: "Day", userId: u.floor.id, skills: ["forklift", "receiving"] },
    { orgId: org.id, name: "Andre Wilkins", badge: "AND", hourlyRate: 21, department: "Warehouse", shift: "Day", skills: ["picking", "packing", "cycle counts"] },
    { orgId: org.id, name: "Hank Dupree", badge: "HAN", hourlyRate: 25, department: "Delivery", shift: "Day", skills: ["CDL class B"] },
  ]);

  // Replenish from the item's vendor when the shelf cannot cover a shipment; billed, and paid when old enough.
  const restock = async (sku: string, need: number, date: string) => {
    const [, , , cost, , , rq, vendorName] = def[sku];
    const qty = Math.max(rq * 2, Math.ceil((need - stock[sku]) / 10) * 10 + rq);
    const po = await createPurchaseOrder(db, actor, { vendorId: vend[vendorName], orderDate: addDays(date, -6), expectedDate: date, lines: [{ itemId: item[sku], qty, unitCost: cost }] });
    await setPoStatus(db, actor, po.id, "sent");
    const lines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
    await receivePurchaseOrder(db, actor, { poId: po.id, receivedAt: at(date, 9), packingSlip: `PS-${between(10000, 99999)}`, lines: lines.map((l) => ({ poLineId: l.id, qty: Number(l.qty), locationId: main.id })) });
    const bill = await createBillFromPo(db, actor, { poId: po.id, billDate: date, vendorRef: `INV-${between(10000, 99999)}` });
    if (date < addDays(T, -21)) await payBill(db, actor, { billId: bill.id, amount: Number(bill.total), paidAt: addDays(date, 18), method: "ach", reference: `ACH ${between(1000, 9999)}` });
    stock[sku] += qty;
  };

  // Orders across the last hundred days: the old ones paid, the middle shipped and owed, the new ones open.
  const skus = P.map((p) => p[0]);
  const regulars = C.filter((c) => c[0] !== "Old Mill Pizza").map((c) => c[0]);
  const buyers = [...regulars, "The Gantry Hotel", "Lowcountry Catering Co", "The Gantry Hotel", "Saltmarsh Oyster Bar"];
  const stats = { draft: 0, confirmed: 0, shipped: 0, paid: 0 };
  const reserved: Record<string, number> = {};
  const COUNT = 110;
  for (let i = 0; i < COUNT; i++) {
    const age = Math.round(((COUNT - i) / COUNT) * 100) + 1;
    const orderDate = addDays(T, -age);
    const stage = i >= COUNT - 2 ? "draft" : i >= COUNT - 7 ? "confirmed" : "shipped";
    const customerName = buyers[i % buyers.length];
    const chosen = new Set<string>();
    const want = between(4, 7);
    // Open orders leave the two products the backorder story is about to that story.
    const range = stage === "shipped" ? skus : skus.filter((x) => x !== "GLS-WINE-12" && x !== "TOGO-CLAM-9");
    while (chosen.size < want) chosen.add(pick(range));
    const lines = [...chosen].map((sku) => ({ itemId: item[sku], qty: def[sku][2] === "Smallwares" || def[sku][2] === "Cutlery" ? between(8, 40) : between(4, 20), sku }));
    // Open orders are promised for the next few days; one confirmed order is already late.
    const promised = stage === "shipped" || i === COUNT - 7 ? addDays(orderDate, between(2, 5)) : addDays(T, between(1, 4));
    const order = await createOrder(db, actor, {
      customerId: cust[customerName],
      customerPo: rnd() < 0.6 ? `PO-${between(2000, 9999)}` : null,
      orderDate,
      promisedDate: promised,
      requestedDate: promised,
      shipVia: "Our truck",
      salesRep: "Dan Whitfield",
      lines: lines.map(({ itemId, qty }) => ({ itemId, qty })),
    });
    if (stage === "draft") {
      stats.draft++;
      continue;
    }
    await confirmOrder(db, actor, order.id, { overrideCredit: true });
    if (stage === "confirmed") {
      // Waiting to be picked: the shelf covers every line, so nothing here is a backorder.
      for (const l of lines) {
        reserved[l.sku] = (reserved[l.sku] ?? 0) + l.qty;
        if (stock[l.sku] < reserved[l.sku]) await restock(l.sku, reserved[l.sku], addDays(T, -2));
      }
      stats.confirmed++;
      continue;
    }
    const late = rnd() < 0.12;
    let shipDate = late ? addDays(promised, between(1, 3)) : addDays(promised, -between(0, 1));
    if (shipDate >= T) shipDate = addDays(T, -1);
    for (const l of lines) {
      if (stock[l.sku] < l.qty) await restock(l.sku, l.qty, addDays(shipDate, -1));
      stock[l.sku] -= l.qty;
    }
    const sh = await shipOrderInFull(db, actor, order.id, main.id, { carrier: "Our truck", tracking: null, shippedAt: at(shipDate, 11), packages: between(2, 14) });
    const inv = await createInvoiceFromShipment(db, actor, { shipmentId: sh.id, issueDate: shipDate, taxRatePct: 0 });
    const paidOn = addDays(shipDate, between(12, 34));
    if (age > 38 && paidOn < T) {
      await recordCustomerPayment(db, actor, { invoiceId: inv.id, amount: Number(inv.total), paidAt: paidOn, method: pick(["ach", "check", "card"] as const), reference: `REF ${between(1000, 9999)}` });
      stats.paid++;
    } else stats.shipped++;
  }

  // One customer is behind: an invoice more than two weeks past its terms, and a call to make about it.
  const owed = [["PAN-HOTEL-FULL", 24], ["SOAP-DISH-GAL", 12], ["TOWEL-BAR-DZ", 20]] as [string, number][];
  const slow = await createOrder(db, actor, { customerId: cust["Dockside Diner"], customerPo: "DD-3307", orderDate: addDays(T, -49), promisedDate: addDays(T, -46), shipVia: "Our truck", salesRep: "Dan Whitfield", lines: owed.map(([sku, qty]) => ({ itemId: item[sku], qty })) });
  await confirmOrder(db, actor, slow.id, { overrideCredit: true });
  for (const [sku, qty] of owed) {
    if (stock[sku] - (reserved[sku] ?? 0) < qty) await restock(sku, qty + (reserved[sku] ?? 0), addDays(T, -47));
    stock[sku] -= qty;
  }
  const slowShip = await shipOrderInFull(db, actor, slow.id, main.id, { carrier: "Our truck", tracking: null, shippedAt: at(addDays(T, -46), 11), packages: 4 });
  await createInvoiceFromShipment(db, actor, { shipmentId: slowShip.id, issueDate: addDays(T, -46), taxRatePct: 0 });

  // Backorders. The hotel wants more wine glasses than the shelf holds: what is there goes now, the rest waits for the glass.
  for (const [sku, q] of [["GLS-ROCKS-10", 20], ["FLT-FORK-DZ", 40]] as [string, number][]) if (stock[sku] - (reserved[sku] ?? 0) < q) await restock(sku, q + (reserved[sku] ?? 0), addDays(T, -2));
  const wine = stock["GLS-WINE-12"];
  const bo1 = await createOrder(db, actor, { customerId: cust["The Gantry Hotel"], customerPo: "GH-88214", orderDate: addDays(T, -3), promisedDate: addDays(T, 4), shipVia: "Our truck", salesRep: "Dan Whitfield", notes: "Banquet season restock. Deliver to loading dock B before 10 am.", lines: [{ itemId: item["GLS-WINE-12"], qty: wine + 60 }, { itemId: item["GLS-ROCKS-10"], qty: 20 }, { itemId: item["FLT-FORK-DZ"], qty: 40 }] });
  await confirmOrder(db, actor, bo1.id, { overrideCredit: true });
  const bo1Lines = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, bo1.id));
  const partial = await createShipment(db, actor, {
    orderId: bo1.id,
    carrier: "Our truck",
    packages: 6,
    lines: bo1Lines.map((l) => ({ orderLineId: l.id, qty: l.itemId === item["GLS-WINE-12"] ? wine : Number(l.qty), locationId: main.id })).filter((l) => l.qty > 0),
  });
  await shipShipment(db, actor, partial.id, { shippedAt: at(addDays(T, -1), 10) });
  await createInvoiceFromShipment(db, actor, { shipmentId: partial.id, issueDate: addDays(T, -1), taxRatePct: 0 });
  stock["GLS-WINE-12"] = 0;
  stock["GLS-ROCKS-10"] -= 20;
  stock["FLT-FORK-DZ"] -= 40;
  const poGlass = await createPurchaseOrder(db, actor, { vendorId: vend["ClearView Glass Co"], orderDate: addDays(T, -4), expectedDate: addDays(T, 3), notes: "Rush: hotel banquet order waiting on this.", lines: [{ itemId: item["GLS-WINE-12"], qty: 120, unitCost: 31 }, { itemId: item["GLS-PINT-16"], qty: 60, unitCost: 26 }] });
  await setPoStatus(db, actor, poGlass.id, "sent");
  await setPoStatus(db, actor, poGlass.id, "confirmed", { confirmedDate: addDays(T, 3), vendorRef: "CV-55120" });
  // The caterer wants more clamshells than there are, and the purchase order that covers them is late.
  if (stock["BAG-KRAFT-HDL"] - (reserved["BAG-KRAFT-HDL"] ?? 0) < 6) await restock("BAG-KRAFT-HDL", 6 + (reserved["BAG-KRAFT-HDL"] ?? 0), addDays(T, -3));
  const bo2 = await createOrder(db, actor, { customerId: cust["Lowcountry Catering Co"], customerPo: "LCC-4471", orderDate: addDays(T, -2), promisedDate: addDays(T, 2), shipVia: "Our truck", salesRep: "Dan Whitfield", lines: [{ itemId: item["TOGO-CLAM-9"], qty: stock["TOGO-CLAM-9"] + 25 }, { itemId: item["BAG-KRAFT-HDL"], qty: 6 }] });
  await confirmOrder(db, actor, bo2.id, { overrideCredit: true });
  const poLate = await createPurchaseOrder(db, actor, { vendorId: vend["Coastal Disposables"], orderDate: addDays(T, -12), expectedDate: addDays(T, -3), lines: [{ itemId: item["TOGO-CLAM-9"], qty: 140, unitCost: 41 }, { itemId: item["TOGO-BOWL-24"], qty: 60, unitCost: 46 }] });
  await setPoStatus(db, actor, poLate.id, "sent");
  // A purchase order still being put together.
  await createPurchaseOrder(db, actor, { vendorId: vend["Summit Smallwares"], orderDate: T, expectedDate: addDays(T, 10), lines: [{ itemId: item["TONG-12"], qty: 180, unitCost: 2.9 }, { itemId: item["PAN-SHEET-HALF"], qty: 150, unitCost: 7.2 }, { description: "Inbound freight", qty: 1, unitCost: 85 }] });
  // The customer on credit hold has an order waiting.
  await createOrder(db, actor, { customerId: cust["Old Mill Pizza"], orderDate: addDays(T, -1), promisedDate: addDays(T, 3), lines: [{ itemId: item["TOGO-CLAM-9"], qty: 4 }, { itemId: item["NAPKIN-DISP"], qty: 2 }] });

  // Overheads and payroll.
  for (const m of [95, 65, 35, 5]) {
    const rent = await createExpenseBill(db, actor, { vendorId: vend["Harbor Point Realty"], billDate: addDays(T, -m), description: "Warehouse rent, 6,000 sq ft", amount: 5200 });
    if (m > 10) await payBill(db, actor, { billId: rent.id, amount: 5200, paidAt: addDays(T, -m + 3), method: "check", reference: `${between(2100, 2199)}` });
  }
  for (const m of [80, 50, 20]) {
    const p = await createExpenseBill(db, actor, { vendorId: vend["Metro Power & Light"], billDate: addDays(T, -m), description: "Electric", amount: between(640, 780) });
    if (m > 25) await payBill(db, actor, { billId: p.id, amount: Number(p.total), paidAt: addDays(T, -m + 12), method: "ach" });
  }
  await createExpenseBill(db, actor, { vendorId: vend["Dockside Freight Lines"], billDate: addDays(T, -8), description: "LTL freight, inbound glassware", amount: 412 });
  for (let d = 98; d >= 0; d -= 14) await payroll(db, org.id, addDays(T, -d), 9400 + between(-250, 250));

  // Prospects, a quote out, and things to chase.
  await db.insert(leads).values([
    { orgId: org.id, company: "Harbor Light Kitchen", contactName: "Renee Baptiste", email: "renee@harborlightkitchen.example.com", source: "referral", stage: "quoting", estimatedValue: 14500, nextAction: "Walk the opening order with the chef", nextActionAt: soon(48), ownerId: u.office.id, expectedClose: addDays(T, 12) },
    { orgId: org.id, company: "Forsyth Park Creamery", contactName: "Owen Marsh", source: "website", stage: "contacted", estimatedValue: 3800, nextAction: "Send cup and lid samples", nextActionAt: soon(24), ownerId: u.office.id },
    { orgId: org.id, company: "Skidaway Yacht Club", contactName: "Paula Trent", source: "cold", stage: "new", estimatedValue: 22000, ownerId: u.owner.id },
  ]);
  // The quote that is out can be filled from the shelf the day it is won, so winning it adds no backorder.
  for (const [sku, qty] of [["GLS-PINT-16", 40], ["GLS-ROCKS-10", 10], ["TOWEL-BAR-DZ", 20]] as [string, number][]) {
    if (stock[sku] - (reserved[sku] ?? 0) < qty) await restock(sku, qty + (reserved[sku] ?? 0), addDays(T, -2));
  }
  const q = await createQuote(db, actor, {
    customerId: cust["Mariner's Brewing Taproom"],
    quoteDate: addDays(T, -2),
    validUntil: addDays(T, 28),
    contactName: "Taproom manager",
    terms: "Prices valid 30 days. Delivery on our truck within the Savannah area at no charge on orders over $250.",
    lines: [
      { itemId: item["GLS-PINT-16"], description: "Pint glass 16 oz, case of 24", qty: 40, unitPrice: 39.5 },
      { itemId: item["GLS-ROCKS-10"], description: "Rocks glass 10 oz, case of 24", qty: 10, unitPrice: 45 },
      { itemId: item["TOWEL-BAR-DZ"], description: "Bar towels, dozen", qty: 20, unitPrice: 14 },
    ],
  });
  await db.update(quotes).set({ status: "sent" }).where(eq(quotes.id, q.id));
  await db.insert(activities).values([
    { orgId: org.id, partyType: "customer", partyId: cust["Dockside Diner"], type: "call", summary: "Invoice is past due; call about payment", userId: u.office.id, dueAt: soon(1) },
    { orgId: org.id, partyType: "customer", partyId: cust["The Gantry Hotel"], type: "call", summary: "Tell the banquet manager when the wine glasses land", userId: u.office.id, dueAt: soon(20) },
    { orgId: org.id, partyType: "vendor", partyId: vend["Coastal Disposables"], type: "email", summary: "Chase the late clamshell PO", userId: u.owner.id, dueAt: soon(-2) },
  ]);
  await patchSettings(db, org.id, {
    overReceiptPct: 0,
    defaultMarginPct: 35,
    company: { legalName: "Tidewater Restaurant Supply Inc.", address: { line1: "310 Telfair Rd", city: "Savannah", state: "GA", postalCode: "31415", country: "US" }, phone: "(912) 555-0170", email: "orders@tidewatersupply.example.com", website: "tidewatersupply.example.com" },
    documents: { quoteTerms: "Prices valid 30 days. Free delivery on our truck over $250 within 40 miles.", poTerms: "Deliver to dock 2, 7 am to 2 pm. Packing slip must show our PO number.", invoiceTerms: "1.5% per month on balances past due.", invoiceFooter: "Thank you for your business. Returns within 14 days in unopened cases." },
  });
  console.log("Seeded Tidewater Restaurant Supply:", stats);
  return org;
}

// ---------------------------------------------------------------------------------------------
// 2. Service firm: projects, time and expenses.
// ---------------------------------------------------------------------------------------------

export async function seedServices(db: DbOrTx, u: DemoUsers) {
  const { org, actor } = await newCompany(db, u, "Brightline Electric", "services", 0);
  const T = today();
  await openingCash(db, org.id, 85000, addDays(T, -90));

  const vend = await addVendors(db, org.id, [
    ["Volt Electrical Wholesale", 30, 2],
    ["City Permit Office", 0, 5],
    ["Carolina Lift & Access", 15, 1],
    ["Fleetline Leasing", 10, 1],
    ["Shoreline Insurance Group", 10, 1],
    ["Elm Street Offices LLC", 10, 1],
  ]);

  // What gets quoted: services with a price and what one usually costs to deliver, no stock.
  const S: [string, string, number, number][] = [
    ["SVC-CALL", "Service call, first hour", 165, 55],
    ["SVC-HOUR", "Electrician, per hour", 125, 44],
    ["PANEL-200", "200A panel upgrade", 3800, 2350],
    ["EV-L2", "Level 2 EV charger install", 1600, 980],
    ["LED-RETRO", "LED fixture retrofit, per fixture", 185, 116],
    ["GEN-LOCK", "Generator interlock install", 950, 430],
    ["INSPECT", "Electrical safety inspection", 325, 110],
  ];
  const svc: Record<string, string> = {};
  for (const [sku, name, price, cost] of S) {
    const [it] = await db.insert(items).values({ orgId: org.id, sku, name, type: "service", uom: sku === "SVC-HOUR" ? "hr" : "ea", category: "Services", salesPrice: price, standardCost: cost }).returning();
    svc[sku] = it.id;
  }

  // name, terms, industry, tax exempt
  const C: [string, number, string, boolean][] = [
    ["Mill Street Properties", 30, "Property management", false],
    ["Blue Ridge Brewing Co", 30, "Brewery", false],
    ["Hawthorne Dental", 30, "Dental practice", false],
    ["Asheville Montessori School", 30, "School", true],
    ["Riverbend HOA", 30, "Homeowners association", false],
    ["French Broad Outfitters", 15, "Retail", false],
    ["The Laurel Inn", 30, "Hotel", false],
    ["K. Abernathy (residence)", 15, "Homeowner", false],
    ["D. Okonkwo (residence)", 15, "Homeowner", false],
    ["Summit Fitness Studio", 30, "Fitness", false],
  ];
  const cust: Record<string, string> = {};
  let cn = 1;
  for (const [name, terms, industry, exempt] of C) {
    const [c] = await db
      .insert(customers)
      .values({ orgId: org.id, code: `C-${String(cn++).padStart(3, "0")}`, name, termsDays: terms, industry, taxExempt: exempt, salesRep: "Maria Castellano", email: `office@${name.toLowerCase().replace(/[^a-z]+/g, "")}.example.com`, phone: `(828) 555-0${between(100, 199)}`, billingAddress: { line1: `${between(10, 900)} ${pick(["Haywood Rd", "Merrimon Ave", "Biltmore Ave", "Lexington Ave", "Riverside Dr"])}`, city: "Asheville", state: "NC", postalCode: String(between(28801, 28806)), country: "US" } })
      .returning();
    cust[name] = c.id;
  }

  // name, badge, cost rate, bill rate, department
  const E: [string, string, number, number, string][] = [
    ["Maria Castellano", "MAR", 52, 135, "Owner, estimator"],
    ["Marcus Bell", "MBL", 44, 125, "Master electrician"],
    ["Priya Raman", "PRI", 42, 125, "Master electrician"],
    ["Tom Okafor", "TOM", 34, 98, "Journeyman"],
    ["Elena Souza", "ELE", 33, 98, "Journeyman"],
    ["Jake Lindqvist", "JAK", 22, 68, "Apprentice"],
    ["Dan Whitfield", "DAN", 27, 0, "Office"],
  ];
  const emp: Record<string, string> = {};
  for (const [name, badge, cost, bill, department] of E) {
    const [e] = await db
      .insert(employees)
      .values({ orgId: org.id, name, badge, hourlyRate: cost, billRate: bill, department, userId: name === "Maria Castellano" ? u.owner.id : name === "Dan Whitfield" ? u.office.id : null, skills: department.includes("Master") ? ["commercial", "service", "controls"] : department === "Journeyman" ? ["commercial", "residential"] : [] })
      .returning();
    emp[name] = e.id;
  }
  await db.insert(employeeTrainings).values([
    { orgId: org.id, employeeId: emp["Marcus Bell"], skill: "NC unlimited electrical license", trainedAt: addDays(T, -300), expiresAt: addDays(T, 65) },
    { orgId: org.id, employeeId: emp["Priya Raman"], skill: "NFPA 70E arc flash", trainedAt: addDays(T, -340), expiresAt: addDays(T, 25) },
    { orgId: org.id, employeeId: emp["Jake Lindqvist"], skill: "OSHA 10", trainedAt: addDays(T, -120), expiresAt: null },
    { orgId: org.id, employeeId: emp["Tom Okafor"], skill: "Aerial lift operator", trainedAt: addDays(T, -400), expiresAt: addDays(T, -35) },
  ]);

  // The last eleven weeks of working days; wd[0] is the last one before today, wd[54] the first of the period.
  const wd: string[] = [];
  for (let d = addDays(T, -1); wd.length < 56; d = addDays(d, -1)) if (isWeekday(d)) wd.push(d);

  /** Log a crew's days on a job: [person, first working day, last working day, hours a day]. */
  const crew = async (projectId: string, rows: [string, number, number, number][], notes: string[]) => {
    for (const [name, from, to, perDay] of rows) {
      for (let i = from; i >= to; i--) {
        const hours = Math.max(0.5, Math.round((perDay + (rnd() - 0.5)) * 4) / 4);
        await logTime(db, actor, { projectId, employeeId: emp[name], workDate: wd[i], hours, notes: pick(notes) });
      }
    }
  };
  /** Materials and other job costs: [working day, what, amount]. */
  const costs = async (projectId: string, rows: [number, string, number][], billable: boolean) => {
    for (const [i, description, amount] of rows) await addExpense(db, actor, { projectId, expenseDate: wd[i], description, amount, billable });
  };
  /** Invoice on a working day; time and materials jobs bill everything up to that day. */
  const bill = async (projectId: string, i: number, opts: { amount?: number; description?: string; paidAfter?: number } = {}) => {
    const inv = await invoiceProject(db, actor, { projectId, issueDate: wd[i], through: wd[i], amount: opts.amount, description: opts.description });
    const paidOn = opts.paidAfter == null ? null : addDays(wd[i], opts.paidAfter);
    if (paidOn && paidOn < T) await recordCustomerPayment(db, actor, { invoiceId: inv.id, amount: Number(inv.total), paidAt: paidOn, method: pick(["check", "ach"] as const), reference: `CHK ${between(1000, 9999)}` });
    return inv;
  };
  const rough = ["Rough-in", "Pulled wire", "Conduit run", "Set boxes", "Terminations", "Panel work", "Trim-out", "Testing and labels"];

  // Finished, fixed price, billed in two stages, paid.
  const panel = await createProject(db, actor, { name: "200A panel upgrade, 44 Mill St", customerId: cust["Mill Street Properties"], billing: "fixed", budgetAmount: 3800, budgetHours: 32, customerPo: "MSP-2291", startDate: wd[54], dueDate: wd[51], tasks: [{ name: "Permit and utility disconnect" }, { name: "Swap panel and service entrance" }, { name: "Inspection" }, { name: "Label and close out" }] });
  await crew(panel.id, [["Marcus Bell", 54, 52, 7.5], ["Jake Lindqvist", 54, 52, 3]], rough);
  await costs(panel.id, [[54, "200A panel, main breaker and breakers", 940], [53, "Service entrance cable and fittings", 310], [54, "Permit", 125]], false);
  await bill(panel.id, 54, { amount: 1900, description: "Deposit, 50%", paidAfter: 3 });
  await bill(panel.id, 51, { amount: 1900, description: "Balance on completion", paidAfter: 20 });
  await setProjectStatus(db, actor, panel.id, "complete");

  // Finished, time and materials, the big job of the quarter: billed twice, paid.
  const canning = await createProject(db, actor, { name: "Canning line power and controls", customerId: cust["Blue Ridge Brewing Co"], billing: "tm", expenseMarkupPct: 15, budgetHours: 480, customerPo: "BRB-7730", startDate: wd[54], dueDate: wd[34], tasks: [{ name: "400A distribution panel and feeders" }, { name: "Conduit and strut to the line" }, { name: "VFDs, disconnects and motor starters" }, { name: "Controls wiring with the integrator" }, { name: "Start-up and as-builts" }] });
  await crew(canning.id, [["Marcus Bell", 51, 34, 7], ["Priya Raman", 54, 46, 7], ["Tom Okafor", 54, 34, 7], ["Elena Souza", 45, 36, 3.5], ["Jake Lindqvist", 51, 46, 4], ["Jake Lindqvist", 45, 40, 4], ["Jake Lindqvist", 39, 36, 7]], ["Feeders and distribution", "Conduit and strut", "VFD disconnects", "Motor starters", "Controls wiring", "Start-up with the integrator"]);
  await costs(canning.id, [[54, "400A distribution panel and feeders", 4850], [50, "Conduit, strut and fittings", 2120], [44, "VFD disconnects and motor starters", 2960], [38, "Control wire, terminations and labels", 780]], true);
  await bill(canning.id, 44, { paidAfter: 14 });
  await bill(canning.id, 34, { paidAfter: 21 });
  await setProjectStatus(db, actor, canning.id, "complete");

  // Finished, time and materials, paid.
  const clubhouse = await createProject(db, actor, { name: "Clubhouse rewire and service upgrade", customerId: cust["Riverbend HOA"], billing: "tm", expenseMarkupPct: 15, budgetHours: 110, startDate: wd[54], dueDate: wd[46], tasks: [{ name: "Replace service and meter base" }, { name: "Rewire kitchen and great room" }, { name: "Inspection" }] });
  await crew(clubhouse.id, [["Elena Souza", 54, 46, 7.5], ["Jake Lindqvist", 54, 52, 4], ["Jake Lindqvist", 51, 46, 3.5]], ["Service and meter base", "Kitchen circuits", "Great room rewire", "Device trim-out"]);
  await costs(clubhouse.id, [[54, "Meter base, service cable and panel", 1380], [50, "NM cable, boxes and devices", 1000]], true);
  await bill(clubhouse.id, 45, { paidAfter: 18 });
  await setProjectStatus(db, actor, clubhouse.id, "complete");

  // Finished, fixed price, three stages; the last invoice is overdue.
  const led = await createProject(db, actor, { name: "LED retrofit, taproom and brewhouse", customerId: cust["Blue Ridge Brewing Co"], billing: "fixed", budgetAmount: 14800, budgetHours: 130, startDate: wd[45], dueDate: wd[36], tasks: [{ name: "Fixture count and photometric check" }, { name: "Taproom fixtures (38)" }, { name: "Brewhouse high bays (22)" }, { name: "Controls and commissioning" }, { name: "Utility rebate paperwork" }] });
  await crew(led.id, [["Priya Raman", 45, 36, 7], ["Elena Souza", 45, 36, 4], ["Jake Lindqvist", 45, 40, 3]], ["Taproom fixtures", "Brewhouse high bays", "Lift work", "Controls wiring", "Commissioning"]);
  await costs(led.id, [[45, "LED fixtures, 60 units", 5280], [41, "Occupancy sensors and controls", 890], [44, "Scissor lift rental, 2 weeks", 640]], false);
  await bill(led.id, 46, { amount: 4440, description: "Deposit, 30%", paidAfter: 5 });
  await bill(led.id, 40, { amount: 5920, description: "Progress, 40% at taproom complete", paidAfter: 16 });
  await bill(led.id, 35, { amount: 4440, description: "Final, 30% on commissioning" });
  await setProjectStatus(db, actor, led.id, "complete");

  // Finished, fixed price, paid in two stages, a healthy margin.
  const corridor = await createProject(db, actor, { name: "Corridor lighting and emergency fixtures", customerId: cust["The Laurel Inn"], billing: "fixed", budgetAmount: 18500, budgetHours: 175, customerPo: "TLI-0412", startDate: wd[35], dueDate: wd[26], tasks: [{ name: "Floors 1 and 2 corridors" }, { name: "Floor 3 and stairwells" }, { name: "Exit and emergency units" }, { name: "Fire marshal walk-through" }] });
  await crew(corridor.id, [["Priya Raman", 35, 26, 7], ["Elena Souza", 35, 26, 7], ["Jake Lindqvist", 35, 26, 3]], ["Corridor fixtures", "Stairwell fixtures", "Exit and emergency units", "Circuit tracing", "Testing"]);
  await costs(corridor.id, [[35, "Corridor fixtures, 64", 3840], [32, "Exit and emergency units, 22", 1650], [30, "Wire, boxes and fittings", 660]], false);
  await bill(corridor.id, 36, { amount: 5550, description: "Deposit, 30%", paidAfter: 6 });
  await bill(corridor.id, 25, { amount: 12950, description: "Balance on completion", paidAfter: 20 });
  await setProjectStatus(db, actor, corridor.id, "complete");

  // Running, time and materials, billed monthly; two weeks of work not yet invoiced.
  const fitout = await createProject(db, actor, { name: "Tenant fit-out, second floor", customerId: cust["Mill Street Properties"], billing: "tm", expenseMarkupPct: 15, budgetHours: 760, customerPo: "MSP-2304", startDate: wd[33], dueDate: addDays(T, 12), tasks: [{ name: "Demo and safe-off" }, { name: "Rough-in power and data" }, { name: "Lighting and controls" }, { name: "Fire alarm devices" }, { name: "Inspection" }, { name: "Trim-out and punch list" }] });
  await crew(
    fitout.id,
    [
      ["Marcus Bell", 33, 0, 6],
      ["Tom Okafor", 33, 12, 7],
      ["Priya Raman", 25, 20, 7],
      ["Elena Souza", 20, 16, 7],
      ["Elena Souza", 12, 12, 7],
      ["Elena Souza", 11, 7, 4],
      ["Elena Souza", 6, 0, 7],
      ["Jake Lindqvist", 33, 26, 4],
      ["Jake Lindqvist", 25, 21, 2],
      ["Jake Lindqvist", 20, 20, 7],
      ["Jake Lindqvist", 19, 12, 5.5],
      ["Jake Lindqvist", 11, 7, 6],
      ["Jake Lindqvist", 6, 0, 4],
    ],
    rough,
  );
  await costs(fitout.id, [[33, "EMT conduit, boxes and fittings", 3260], [28, "THHN wire, 14 spools", 2180], [22, "Receptacles, switches and plates", 1415], [14, "Recessed and linear fixtures", 4820], [6, "Breakers and panel schedule", 1290], [2, "Fire alarm devices", 960]], true);
  await bill(fitout.id, 22, { paidAfter: 12 });
  await bill(fitout.id, 10);

  // Finished, billed, not yet paid.
  const exam = await createProject(db, actor, { name: "Exam room circuits and data drops", customerId: cust["Hawthorne Dental"], billing: "tm", expenseMarkupPct: 15, startDate: wd[25], dueDate: wd[21], tasks: [{ name: "Dedicated circuits for chairs 3 and 4" }, { name: "Data drops (8)" }, { name: "After-hours cutover" }] });
  await crew(exam.id, [["Elena Souza", 25, 21, 7], ["Jake Lindqvist", 25, 21, 5]], ["Dedicated circuits", "Data drops", "After-hours cutover", "Testing"]);
  await costs(exam.id, [[25, "Cat6 cable, jacks and plates", 365], [24, "Breakers, MC cable", 240]], true);
  await bill(exam.id, 20);
  await setProjectStatus(db, actor, exam.id, "complete");

  // Fixed price, deposit paid and a progress invoice out; hours are nearly used up.
  const classroom = await createProject(db, actor, { name: "Classroom wing lighting controls", customerId: cust["Asheville Montessori School"], billing: "fixed", budgetAmount: 9200, budgetHours: 80, startDate: wd[19], dueDate: addDays(T, 9), tasks: [{ name: "Controls layout with facilities" }, { name: "Rooms 1 to 6" }, { name: "Rooms 7 to 12" }, { name: "Programming and teacher walkthrough" }] });
  await crew(classroom.id, [["Priya Raman", 19, 8, 5.5], ["Jake Lindqvist", 19, 12, 1.5]], ["Rooms 1 to 6", "Rooms 7 to 12", "Controls programming", "Low-voltage wiring"]);
  await costs(classroom.id, [[19, "Wireless dimmers and sensors, 12 rooms", 2380], [15, "Low-voltage cable and plates", 310]], false);
  await bill(classroom.id, 20, { amount: 2760, description: "Deposit, 30%", paidAfter: 7 });
  await bill(classroom.id, 10, { amount: 3680, description: "Progress, 40% at rooms 1 to 6" });

  // On hold, waiting for someone else.
  const kitchen = await createProject(db, actor, { name: "Kitchen remodel rough-in", customerId: cust["D. Okonkwo (residence)"], billing: "tm", expenseMarkupPct: 15, budgetHours: 30, startDate: wd[15], notes: "On hold: cabinets delayed three weeks. Return for trim-out when the GC calls." });
  await crew(kitchen.id, [["Elena Souza", 15, 13, 7]], ["Kitchen rough-in", "Island circuits", "Under-cabinet lighting feed"]);
  await costs(kitchen.id, [[15, "NM cable, boxes, AFCI and GFCI breakers", 420]], true);
  await setProjectStatus(db, actor, kitchen.id, "on_hold");

  // Fixed price and well over its hours: the one to look at.
  const chargers = await createProject(db, actor, { name: "EV chargers, guest parking (4)", customerId: cust["The Laurel Inn"], billing: "fixed", budgetAmount: 6400, budgetHours: 44, startDate: wd[11], dueDate: addDays(T, 3), notes: "Trenching hit rock on the east run; two extra days.", tasks: [{ name: "Load calculation and permit" }, { name: "Trench and conduit" }, { name: "Pull feeders, set pedestals" }, { name: "Commission chargers" }] });
  await crew(chargers.id, [["Tom Okafor", 11, 3, 5.5], ["Elena Souza", 11, 7, 3]], ["Trench and conduit", "Pulled feeders", "Set pedestals", "Rock on the east run"]);
  await costs(chargers.id, [[11, "Level 2 chargers, 4", 2240], [10, "PVC conduit, feeders and breakers", 870], [6, "Mini excavator rental, 2 extra days", 520]], false);
  await bill(chargers.id, 12, { amount: 1920, description: "Deposit, 30%", paidAfter: 4 });

  // A one-day job, billed, due soon.
  const interlock = await createProject(db, actor, { name: "Generator interlock", customerId: cust["K. Abernathy (residence)"], billing: "fixed", budgetAmount: 950, budgetHours: 6, startDate: wd[7], dueDate: wd[7] });
  await crew(interlock.id, [["Priya Raman", 7, 7, 5]], ["Interlock kit and inlet box"]);
  await costs(interlock.id, [[7, "Interlock kit, inlet box, 30A breaker", 215]], false);
  await bill(interlock.id, 6, { amount: 950, description: "Generator interlock, complete" });
  await setProjectStatus(db, actor, interlock.id, "complete");

  // Running, nothing billed yet.
  const pool = await createProject(db, actor, { name: "Pool house subpanel", customerId: cust["Riverbend HOA"], billing: "tm", expenseMarkupPct: 15, budgetHours: 48, startDate: wd[6], dueDate: addDays(T, 6), tasks: [{ name: "Feeder from clubhouse" }, { name: "Set subpanel and GFCI circuits" }, { name: "Bonding and inspection" }] });
  await crew(pool.id, [["Tom Okafor", 2, 0, 7], ["Jake Lindqvist", 6, 0, 3]], ["Feeder from clubhouse", "Set subpanel", "GFCI circuits", "Bonding"]);
  await costs(pool.id, [[6, "100A subpanel, feeder cable", 690], [2, "GFCI breakers and in-use covers", 245]], true);

  const studio = await createProject(db, actor, { name: "Studio panel and mini-split circuits", customerId: cust["Summit Fitness Studio"], billing: "tm", expenseMarkupPct: 15, budgetHours: 60, startDate: wd[6], dueDate: addDays(T, 5), tasks: [{ name: "Panel schedule and load check" }, { name: "Three mini-split circuits" }, { name: "Disconnects on the roof" }] });
  await crew(studio.id, [["Priya Raman", 6, 0, 6]], ["Load check", "Mini-split circuits", "Roof disconnects"]);
  await costs(studio.id, [[6, "100A panel and breakers", 610], [3, "Disconnects, whips and wire", 385]], true);

  // Small jobs for one landlord, billed monthly.
  const calls = await createProject(db, actor, { name: "Service calls, Mill Street buildings", customerId: cust["Mill Street Properties"], billing: "tm", expenseMarkupPct: 15, startDate: wd[49], notes: "Standing work order. Bill monthly.", tasks: [{ name: "Unit 3B: dead outlets" }, { name: "Lobby lights on timer" }, { name: "Unit 5A: breaker trips" }] });
  for (const [i, who, hours, note] of [[49, "Marcus Bell", 1.5, "Unit 3B: dead outlets, failed backstab"], [40, "Marcus Bell", 1.5, "Lobby lights: replaced time clock"], [30, "Marcus Bell", 2, "Unit 5A: breaker trips, shared neutral"], [21, "Marcus Bell", 2, "Parking lot pole light out"], [9, "Elena Souza", 1.5, "Unit 2C: range circuit"], [3, "Marcus Bell", 2, "Exit sign battery, stairwell B"]] as [number, string, number, string][]) {
    await logTime(db, actor, { projectId: calls.id, employeeId: emp[who], workDate: wd[i], hours, notes: note });
  }
  await costs(calls.id, [[40, "Astronomical time clock", 138], [21, "LED pole fixture", 310], [3, "Exit sign battery", 24]], true);
  await bill(calls.id, 25, { paidAfter: 10 });

  // Won from a quote, not started.
  const q1 = await createQuote(db, actor, { customerId: cust["French Broad Outfitters"], quoteDate: addDays(T, -8), validUntil: addDays(T, 22), contactName: "Store manager", terms: "30% deposit to schedule. Balance on completion. Work after store hours.", lines: [{ itemId: svc["LED-RETRO"], description: "Track and display lighting, 22 heads", qty: 22, unitPrice: 185, materialCost: 82, laborCost: 34 }, { description: "Dimming controls and programming", qty: 1, unitPrice: 780, materialCost: 290, laborCost: 170 }, { description: "Remove and recycle old fixtures", qty: 1, unitPrice: 350, laborCost: 135, outsideCost: 60 }] });
  const refresh = await projectFromQuote(db, actor, q1.id, { billing: "fixed", customerPo: "FBO-118", dueDate: addDays(T, 20) });
  await db.update(projects).set({ name: "Retail lighting refresh", status: "planned", startDate: addDays(T, 6), budgetHours: 36 }).where(eq(projects.id, refresh.id));

  // A quote out and prospects.
  const q2 = await createQuote(db, actor, { customerId: cust["Riverbend HOA"], quoteDate: addDays(T, -4), validUntil: addDays(T, 26), contactName: "Board treasurer", terms: "Price holds 30 days. Trenching by others unless noted.", lines: [{ description: "Parking lot lighting: 12 LED pole heads, photocells", qty: 12, unitPrice: 1150, materialCost: 520, laborCost: 205 }, { description: "Underground feeders and pole bases", qty: 1, unitPrice: 4200, materialCost: 1350, laborCost: 1480 }, { description: "Permit and engineering letter", qty: 1, unitPrice: 600, outsideCost: 450 }] });
  await db.update(quotes).set({ status: "sent" }).where(eq(quotes.id, q2.id));
  await db.insert(leads).values([
    { orgId: org.id, company: "Black Mountain Roasters", contactName: "Ines Calloway", email: "ines@blackmountainroasters.example.com", source: "referral", stage: "contacted", estimatedValue: 46000, nextAction: "Walk the roastery build-out with the GC", nextActionAt: soon(48), ownerId: u.owner.id, expectedClose: addDays(T, 30) },
    { orgId: org.id, company: "Haywood Street Lofts", contactName: "Paul Ferris", source: "website", stage: "new", estimatedValue: 12500, nextAction: "Call back about common-area lighting", nextActionAt: soon(24), ownerId: u.office.id },
    { orgId: org.id, company: "Weaverville Veterinary", contactName: "Dr. Amy Sato", source: "referral", stage: "lost", estimatedValue: 8000, lostReason: "Stayed with their current contractor." },
  ]);
  await db.insert(activities).values([
    { orgId: org.id, partyType: "customer", partyId: cust["Blue Ridge Brewing Co"], type: "call", summary: "Final retrofit invoice is overdue; ask about the rebate check", userId: u.owner.id, dueAt: soon(2) },
    { orgId: org.id, partyType: "customer", partyId: cust["The Laurel Inn"], type: "email", summary: "Send a change order for the rock on the east trench", userId: u.owner.id, dueAt: soon(-3) },
  ]);

  // Overheads: supply house statements, rent, vans, insurance; payroll every two weeks.
  for (const [ago, amount, desc, paid] of [[56, 19800, "Monthly statement: distribution gear, fixtures, wire", true], [26, 17400, "Monthly statement: conduit, wire, fixtures, devices", false], [2, 12900, "Statement to date: chargers, panels, fire alarm devices", false]] as [number, number, string, boolean][]) {
    const b = await createExpenseBill(db, actor, { vendorId: vend["Volt Electrical Wholesale"], billDate: addDays(T, -ago), description: desc, amount, expenseSubtype: "cogs" });
    if (paid) await payBill(db, actor, { billId: b.id, amount, paidAt: addDays(T, -ago + 24), method: "ach", reference: `ACH ${between(1000, 9999)}` });
  }
  for (const m of [70, 40, 10]) {
    for (const [vendor, desc, amount] of [["Elm Street Offices LLC", "Shop and office rent", 1850], ["Fleetline Leasing", "Van leases (3)", 1740], ["Shoreline Insurance Group", "General liability and workers' comp", 1120]] as [string, string, number][]) {
      const b = await createExpenseBill(db, actor, { vendorId: vend[vendor], billDate: addDays(T, -m), description: desc, amount });
      await payBill(db, actor, { billId: b.id, amount, paidAt: addDays(T, -m + 4), method: "ach" });
    }
  }
  await createExpenseBill(db, actor, { vendorId: vend["Carolina Lift & Access"], billDate: addDays(T, -6), description: "Mini excavator, Laurel Inn", amount: 520, expenseSubtype: "cogs" });
  for (let d = 70; d >= 0; d -= 14) await payroll(db, org.id, addDays(T, -d), 18100 + between(-400, 400));

  await patchSettings(db, org.id, {
    defaultMarginPct: 40,
    company: { legalName: "Brightline Electric LLC", address: { line1: "27 Elm St, Unit C", city: "Asheville", state: "NC", postalCode: "28801", country: "US" }, phone: "(828) 555-0114", email: "office@brightlineelectric.example.com", website: "brightlineelectric.example.com", taxId: "NC lic. U-31877" },
    documents: { quoteTerms: "Price holds 30 days. 30% deposit to schedule; balance on completion unless staged above. Permit fees at cost.", invoiceTerms: "Due on the terms shown. 1.5% per month on balances past due.", invoiceFooter: "Licensed and insured. NC unlimited electrical license U-31877. Thank you." },
  });
  const n = await db.select({ id: projects.id }).from(projects).where(eq(projects.orgId, org.id));
  console.log(`Seeded Brightline Electric: ${n.length} projects`);
  return org;
}

/** The demo's three people, for building these companies in a database the demo seed has filled. */
export async function demoUsers(db: DbOrTx): Promise<DemoUsers> {
  const rows = await db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.email, ["owner@kitwise.demo", "office@kitwise.demo", "floor@kitwise.demo"]));
  const by = (e: string) => ({ id: rows.find((r) => r.email === e)!.id });
  return { owner: by("owner@kitwise.demo"), office: by("office@kitwise.demo"), floor: by("floor@kitwise.demo") };
}
