import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { items, locations, orgs, users } from "@/lib/db/schema";
import { seedBooks } from "@/modules/books/service";
import { onHand } from "@/modules/inventory/service";
import { rollUpCost } from "@/modules/items/service";
import { guessEntity, heuristicMapping } from "./mapping";
import { parseSpreadsheet } from "./parse";
import { runImport } from "./service";

let db: Db;
let actor: { orgId: string; userId: string };

beforeAll(async () => {
  db = await createTestDb();
  const [org] = await db.insert(orgs).values({ name: "Import Shop", slug: "import" }).returning();
  const [user] = await db.insert(users).values({ email: "i@x.test", name: "I", passwordHash: "x" }).returning();
  actor = { orgId: org.id, userId: user.id };
  await seedBooks(db, org.id);
  await db.insert(locations).values({ orgId: org.id, code: "MAIN", name: "Main", type: "stock" });
});

describe("importer: messy spreadsheets in, records out", () => {
  it("recognises an item list with odd headers and maps the columns", () => {
    const csv = "Part #,Description,Make/Buy,U/M,Std Cost,Qty On Hand,Supplier\nKIT-100,Sensor kit assy,M,EA,$12.50,0,\nPLATE-1,Alum plate 6x6,B,ea,\"1,234.00\",40,Metal Supply\n";
    const [sheet] = parseSpreadsheet("items.csv", Buffer.from(csv));
    expect(sheet.headers).toEqual(["Part #", "Description", "Make/Buy", "U/M", "Std Cost", "Qty On Hand", "Supplier"]);
    expect(guessEntity(sheet.headers, sheet.rows)).toBe("items");
    const m = heuristicMapping("items", sheet.headers);
    expect(m.sku).toBe("Part #");
    expect(m.name).toBe("Description");
    expect(m.type).toBe("Make/Buy");
    expect(m.uom).toBe("U/M");
    expect(m.standardCost).toBe("Std Cost");
    expect(m.onHand).toBe("Qty On Hand");
    expect(m.vendor).toBe("Supplier");
  });

  it("imports items with opening stock, then a BOM that references them, idempotently", async () => {
    const itemsCsv = "Part #,Description,Make/Buy,U/M,Std Cost,Qty On Hand\nKIT-100,Sensor kit assy,M,EA,0,0\nPLATE-1,Alum plate 6x6,B,ea,\"1,234.00\",40\nSCREW-4,M4 screw,B,ea,0.05,1000\n";
    const [sheet] = parseSpreadsheet("items.csv", Buffer.from(itemsCsv));
    const r1 = await runImport(db, actor, "items", heuristicMapping("items", sheet.headers), sheet.rows);
    expect(r1).toMatchObject({ created: 3, updated: 0, errors: [] });
    const [plate] = await db.select().from(items).where(eq(items.sku, "PLATE-1"));
    expect(Number(plate.standardCost)).toBe(1234);
    expect(await onHand(db, actor.orgId, plate.id)).toBe(40);

    // Re-import the same file: updates, no duplicates, no double stock.
    const r2 = await runImport(db, actor, "items", heuristicMapping("items", sheet.headers), sheet.rows);
    expect(r2).toMatchObject({ created: 0, updated: 3 });
    expect(await onHand(db, actor.orgId, plate.id)).toBe(40);

    const bomCsv = "Assembly,Component,Qty Per,Scrap %\nKIT-100,PLATE-1,1,0\nKIT-100,SCREW-4,4,10\n";
    const [bom] = parseSpreadsheet("bom.csv", Buffer.from(bomCsv));
    expect(guessEntity(bom.headers, bom.rows)).toBe("bom");
    const r3 = await runImport(db, actor, "bom", heuristicMapping("bom", bom.headers), bom.rows);
    expect(r3).toMatchObject({ created: 2, errors: [] });
    const [kit] = await db.select().from(items).where(eq(items.sku, "KIT-100"));
    const cost = await rollUpCost(db, actor.orgId, kit.id);
    // 1234 + 4 * 1.10 * 0.05 = 1234.22
    expect(cost.total).toBeCloseTo(1234.22, 4);
  });

  it("reports row errors without aborting the rest", async () => {
    const bomCsv = "Assembly,Component,Qty Per\nKIT-100,NOPE-1,1\nKIT-100,PLATE-1,2\n";
    const [bom] = parseSpreadsheet("bom.csv", Buffer.from(bomCsv));
    const r = await runImport(db, actor, "bom", heuristicMapping("bom", bom.headers), bom.rows);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain("NOPE-1");
    expect(r.updated).toBe(1);
  });
});

import { accounts, customerPrices, customers, invoices, journalLines, vendorBills, vendors } from "@/lib/db/schema";
import { and } from "drizzle-orm";
import { detectSource, ENTITIES } from "./mapping";
import { splitAddress, toDate } from "./parse";
import { planTrialBalance } from "./trial-balance";
import { previewImport } from "./validate";
import { balanceOfSubtype } from "@/modules/books/service";

describe("importer: files other systems export", () => {
  it("splits a one-column address and reads dates in any shape", () => {
    expect(splitAddress("123 Main St\nSuite 4\nSpringfield, IL 62701")).toEqual({ line1: "123 Main St", line2: "Suite 4", city: "Springfield", state: "IL", postalCode: "62701" });
    expect(splitAddress("88 Harbor Rd, San Jose, CA 95110")).toEqual({ line1: "88 Harbor Rd", city: "San Jose", state: "CA", postalCode: "95110" });
    expect(toDate("01/31/2026")).toBe("2026-01-31");
    expect(toDate("31/01/2026")).toBe("2026-01-31");
    expect(toDate("2026-01-31")).toBe("2026-01-31");
  });

  it("recognises a QuickBooks Online customer list and loads it, address and contact included", async () => {
    const csv = 'Customer,Phone Numbers,Email,Full Name,Billing Address,Shipping Address\n"Helix Medical Devices","(555) 201-3344","ap@helix.test","Dana Ruiz","400 Innovation Way\nSuite 210\nBoston, MA 02210","400 Innovation Way\nBoston, MA 02210"\n"Greenfield Robotics",,"buyer@greenfield.test",,"12 Mill Rd\nAkron, OH 44301",\n';
    const [sheet] = parseSpreadsheet("customers.csv", Buffer.from(csv));
    const known = detectSource(sheet.headers, sheet.preamble);
    expect(known?.system).toBe("QuickBooks Online");
    expect(known?.kind).toBe("customers");
    expect(known?.mapping.address).toBe("Billing Address");
    const r = await runImport(db, actor, "customers", known!.mapping, sheet.rows, { system: known!.system });
    expect(r).toMatchObject({ created: 2, errors: [] });
    const [helix] = await db.select().from(customers).where(and(eq(customers.orgId, actor.orgId), eq(customers.name, "Helix Medical Devices")));
    expect(helix.billingAddress).toEqual({ line1: "400 Innovation Way", line2: "Suite 210", city: "Boston", state: "MA", postalCode: "02210" });
    expect(helix.phone).toBe("(555) 201-3344");
    // The same file again updates, it does not duplicate.
    const again = await runImport(db, actor, "customers", known!.mapping, sheet.rows);
    expect(again).toMatchObject({ created: 0, updated: 2 });
  });

  it("recognises a Xero contacts export and a Sage 100 item export", async () => {
    const xero = "*ContactName,AccountNumber,EmailAddress,FirstName,LastName,POAttentionTo,POAddressLine1,POAddressLine2,POCity,PORegion,POPostalCode,POCountry,PhoneNumber,TaxNumber,Website\nMetro Fasteners Ltd,V-100,sales@metro.test,Lee,Park,,9 Bolt St,,Toronto,ON,M5V 2T6,Canada,416 555 0100,,\n";
    const [sheet] = parseSpreadsheet("contacts.csv", Buffer.from(xero));
    const known = detectSource(sheet.headers);
    expect(known?.system).toBe("Xero");
    expect(known?.mapping.name).toBe("*ContactName");
    expect(known?.mapping.contactName).toBe("FirstName + LastName");
    // Loaded as vendors: the user switches the kind for a supplier list.
    const r = await runImport(db, actor, "vendors", { ...heuristicMapping("vendors", sheet.headers), ...Object.fromEntries(Object.entries(known!.mapping).filter(([, v]) => v)) }, sheet.rows);
    expect(r).toMatchObject({ created: 1, errors: [] });
    const [metro] = await db.select().from(vendors).where(and(eq(vendors.orgId, actor.orgId), eq(vendors.code, "V-100")));
    expect(metro.address?.city).toBe("Toronto");

    const sage = "ItemCode,ItemCodeDesc,ProductType,ProcurementType,SalesUnitOfMeasure,StandardUnitCost,StandardUnitPrice,ReorderPointQty,PrimaryVendorNo,TotalQuantityOnHand\nBOLT-M8,M8 hex bolt,Raw Material,Buy,EACH,0.12,0.30,500,V-100,1200\nFRAME-A,Frame assembly A,Finished Good,Make,EACH,48,95,0,,0\n";
    const [s2] = parseSpreadsheet("items.csv", Buffer.from(sage));
    const k2 = detectSource(s2.headers);
    expect(k2?.system).toBe("Sage 100");
    expect(k2?.kind).toBe("items");
    const r2 = await runImport(db, actor, "items", k2!.mapping, s2.rows);
    expect(r2).toMatchObject({ created: 2, errors: [] });
    const [bolt] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, "BOLT-M8")));
    expect(bolt.type).toBe("buy");
    expect(bolt.preferredVendorId).toBe(metro.id);
    expect(await onHand(db, actor.orgId, bolt.id)).toBe(1200);
    const [frame] = await db.select().from(items).where(and(eq(items.orgId, actor.orgId), eq(items.sku, "FRAME-A")));
    expect(frame.type).toBe("make");
  });

  it("loads a price list with customer and quantity breaks", async () => {
    const csv = "SKU,Customer,From qty,Unit price\nBOLT-M8,,1,0.30\nBOLT-M8,Helix Medical Devices,100,0.25\nBOLT-M8,Helix Medical Devices,1000,0.21\n";
    const [sheet] = parseSpreadsheet("prices.csv", Buffer.from(csv));
    expect(guessEntity(sheet.headers, sheet.rows)).toBe("prices");
    const r = await runImport(db, actor, "prices", heuristicMapping("prices", sheet.headers), sheet.rows);
    expect(r).toMatchObject({ created: 3, errors: [] });
    const again = await runImport(db, actor, "prices", heuristicMapping("prices", sheet.headers), sheet.rows);
    expect(again).toMatchObject({ created: 0, updated: 3 });
    expect((await db.select().from(customerPrices).where(eq(customerPrices.orgId, actor.orgId))).length).toBe(3);
  });

  it("brings in open invoices from a Xero line export, adding lines up and posting against opening balance equity", async () => {
    const csv = "*ContactName,EmailAddress,*InvoiceNumber,Reference,*InvoiceDate,*DueDate,InventoryItemCode,*Description,*Quantity,*UnitAmount,*AccountCode,*TaxType\nHelix Medical Devices,,INV-1041,PO 7781,15/11/2026,30/12/2026,,Sensor kits,10,340,200,Tax Exempt\nHelix Medical Devices,,INV-1041,PO 7781,15/11/2026,30/12/2026,,Freight,1,120,200,Tax Exempt\nNew Customer Co,,INV-1050,,20/11/2026,20/12/2026,,Service,1,500,200,Tax Exempt\n";
    const [sheet] = parseSpreadsheet("invoices.csv", Buffer.from(csv));
    const known = detectSource(sheet.headers);
    expect(known?.kind).toBe("open_invoices");
    const mapping = { ...heuristicMapping("open_invoices", sheet.headers), ...Object.fromEntries(Object.entries(known!.mapping).filter(([, v]) => v)) };
    const check = await previewImport(db, actor.orgId, "open_invoices", mapping, sheet.rows);
    expect(check.docs).toMatchObject({ count: 2, total: 4020, newParties: 1 });
    const arBefore = await balanceOfSubtype(db, actor.orgId, "accounts_receivable");
    const r = await runImport(db, actor, "open_invoices", mapping, sheet.rows, { asOf: "2026-12-01", system: "Xero" });
    expect(r).toMatchObject({ created: 2, errors: [] });
    const [inv] = await db.select().from(invoices).where(and(eq(invoices.orgId, actor.orgId), eq(invoices.number, "INV-1041")));
    expect(Number(inv.total)).toBe(3520);
    expect(inv.issueDate).toBe("2026-11-15");
    expect(inv.status).toBe("issued");
    expect(await balanceOfSubtype(db, actor.orgId, "accounts_receivable")).toBeCloseTo(arBefore + 4020, 2);
    expect(Math.abs(await balanceOfSubtype(db, actor.orgId, "opening_balance"))).toBeCloseTo(4020, 2);
    // Same file again: nothing doubles.
    const again = await runImport(db, actor, "open_invoices", mapping, sheet.rows, { asOf: "2026-12-01" });
    expect(again).toMatchObject({ created: 0, skipped: 2 });
  });

  it("brings in unpaid bills from a QuickBooks report, with the vendor named on a group row", async () => {
    const csv = ",Date,Transaction Type,Num,Vendor,Due Date,Amount,Open Balance\nMetro Fasteners Ltd,,,,,,,\n,11/02/2026,Bill,8831,Metro Fasteners Ltd,12/02/2026,\"1,250.00\",\"1,250.00\"\n,11/20/2026,Bill,8902,,12/20/2026,300.00,300.00\nTotal for Metro Fasteners Ltd,,,,,,\"1,550.00\",\"1,550.00\"\nTOTAL,,,,,,\"1,550.00\",\"1,550.00\"\n";
    const [sheet] = parseSpreadsheet("bills.csv", Buffer.from(csv));
    const known = detectSource(sheet.headers);
    expect(known?.kind).toBe("open_bills");
    const mapping = { ...heuristicMapping("open_bills", sheet.headers), ...Object.fromEntries(Object.entries(known!.mapping).filter(([, v]) => v)) };
    const r = await runImport(db, actor, "open_bills", mapping, sheet.rows, { asOf: "2026-12-01", system: "QuickBooks Online" });
    expect(r).toMatchObject({ created: 2, errors: [] });
    const bills = await db.select().from(vendorBills).where(and(eq(vendorBills.orgId, actor.orgId), eq(vendorBills.status, "approved")));
    expect(bills.map((b) => b.vendorRef).sort()).toEqual(["8831", "8902"]);
    expect(await balanceOfSubtype(db, actor.orgId, "accounts_payable")).toBeCloseTo(1550, 2);
  });

  it("matches a trial balance to the chart, skips receivables and payables, and posts one balanced entry", async () => {
    const csv = ",Debit,Credit\nChecking,\"12,400.00\",\nAccounts Receivable (A/R),\"3,900.00\",\nInventory Asset,\"8,000.00\",\nAccounts Payable (A/P),,\"1,550.00\"\nOpening Balance Equity,,\"5,000.00\"\nOwner's Equity,,\"10,000.00\"\nRent Expense,\"2,250.00\",\nSales,,\"10,000.00\"\nTOTAL,\"26,550.00\",\"26,550.00\"\n";
    const [sheet] = parseSpreadsheet("tb.csv", Buffer.from(csv));
    expect(guessEntity(sheet.headers, sheet.rows, "Import Shop | Trial Balance | As of December 1, 2026")).toBe("trial_balance");
    const mapping = heuristicMapping("trial_balance", sheet.headers);
    expect(mapping.account).toBe("Column 1");
    const plan = await planTrialBalance(db, actor.orgId, mapping, sheet.rows);
    const by = (name: string) => plan.lines.find((l) => l.account === name)!;
    expect(by("Checking").target.kind).toBe("existing");
    expect(by("Accounts Receivable (A/R)").target).toMatchObject({ kind: "skip" });
    expect(by("Accounts Payable (A/P)").target).toMatchObject({ kind: "skip" });
    expect(by("Rent Expense").target).toMatchObject({ kind: "new", type: "expense" });
    expect(by("Sales").target.kind).toBe("existing");
    expect(plan.lines.some((l) => /^total/i.test(l.account))).toBe(false);
    const cashBefore = await balanceOfSubtype(db, actor.orgId, "cash");
    const r = await runImport(db, actor, "trial_balance", mapping, sheet.rows, { asOf: "2026-12-01", system: "QuickBooks Online" });
    expect(r.errors).toEqual([]);
    expect(r.notes.join(" ")).toContain("1 account added");
    expect(await balanceOfSubtype(db, actor.orgId, "cash")).toBeCloseTo(cashBefore + 12400, 2);
    const [rent] = await db.select().from(accounts).where(and(eq(accounts.orgId, actor.orgId), eq(accounts.name, "Rent Expense")));
    expect(rent.type).toBe("expense");
    const [tb] = await db.select({ d: sql<number>`coalesce(sum(${journalLines.debit}),0)`.mapWith(Number), c: sql<number>`coalesce(sum(${journalLines.credit}),0)`.mapWith(Number) }).from(journalLines).where(eq(journalLines.orgId, actor.orgId));
    expect(Math.abs(tb.d - tb.c)).toBeLessThan(0.005);
  });

  it("previews what a file will do: duplicates in the file, rows that cannot load, and near matches on file", async () => {
    const csv = "Customer,Email,Terms\nHelix Medical Devices Inc.,ap@helix.test,Net 45\nBrand New Shop,new@shop.test,30\nBrand New Shop,new@shop.test,30\n,missing@name.test,30\nAnother One,x@y.test,soon\n";
    const [sheet] = parseSpreadsheet("c.csv", Buffer.from(csv));
    const mapping = heuristicMapping("customers", sheet.headers);
    const check = await previewImport(db, actor.orgId, "customers", mapping, sheet.rows);
    expect(check.counts).toMatchObject({ update: 1, bad: 2, skip: 1 });
    expect(check.similar).toEqual([]); // "Helix Medical Devices Inc." is the customer on file by name once suffixes are set aside
    expect(check.duplicatesInFile).toEqual(["Brand New Shop"]);
    expect(check.problems.some((p) => p.text.includes("not a number"))).toBe(true);
    const near = await previewImport(db, actor.orgId, "customers", mapping, [{ Customer: "Helix Medical Device Co", Email: "", Terms: "" }]);
    expect(near.similar[0]?.match).toContain("Helix Medical Devices");
    expect(Object.keys(ENTITIES)).toContain("trial_balance");
  });
});
