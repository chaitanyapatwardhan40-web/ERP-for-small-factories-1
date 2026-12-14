import { beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq, sql } from "drizzle-orm";
import { createTestDb, type Db } from "@/lib/db";
import { putBackSamples, readImage } from "@/lib/db/sample-image";
import {
  accounts,
  apiRequests,
  attachments,
  contacts,
  customers,
  inboundEvents,
  integrations,
  items,
  journalEntries,
  journalLines,
  locations,
  messages,
  orgs,
  salesOrderLines,
  salesOrders,
  shipmentLabels,
  shipments,
  shopLinks,
  users,
  webhookDeliveries,
} from "@/lib/db/schema";
import { today } from "@/lib/money";
import { can, lookOnly } from "@/lib/roles";
import { seal, unseal } from "@/lib/secrets";
import { balanceOfSubtype } from "@/modules/books/service";
import { createOrder, confirmOrder } from "@/modules/sales/service";
import { shipShipment, createShipment } from "@/modules/shipping/service";
import { applyTracking, buyLabel, connectEasypost, labelMode, notifyShipped, quoteLabel, serviceLabel, voidLabel } from "@/modules/labels/service";
import { easypostSignature, verifyEasypostSignature, countryCode } from "@/modules/labels/easypost";
import { sampleRates } from "@/modules/labels/sample";
import { accountantExport, periodLines, quickbooksCsv, summarize, toCents, xeroCsv } from "@/modules/books/accountant";
import { createPortalLink, peekPortalLink, portalCookieFor, portalOverview, portalWho, redeemPortalLink, requestPortalLinks, submitPortalPo } from "@/modules/portal/service";
import { readPortalToken } from "@/modules/portal/token";
import { availableToSell, findOrCreateWebCustomer, ordersFromOutside, orderPageFor, placeWebOrder } from "@/modules/webshop/service";
import { connectShopify, receiveShopifyOrder, shopDomain, shopifySignature, syncShopifyStock, verifyShopifySignature, type ShopifyOrder } from "@/modules/webshop/shopify";
import { createApiKey, keyFor, revokeApiKey } from "@/modules/api/keys";
import { createEndpoint, deliverDue, signWebhook } from "@/modules/api/webhooks";
import { handleApi } from "@/modules/api/router";
import { createPracticeOrg } from "@/modules/platform/clone";
import { orgTables } from "@/modules/platform/export";

/**
 * Checkpoint 6, the seams: labels, the accountant's export and login, the
 * customer portal, orders from the web and Shopify, the API and webhooks.
 * Outside services are played by fake fetch functions that answer the way
 * EasyPost and Shopify document.
 */
let db: Db;
let orgId = "";
let actor = { orgId: "", userId: "" };
let main = "";
const sku: Record<string, string> = {};

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
function fakeFetch(handler: (c: Call) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call = { url: String(input), method: init?.method ?? "GET", headers, body: init?.body ? String(init.body) : "" };
    calls.push(call);
    const r = await handler(call);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { fn, calls };
}

beforeAll(async () => {
  db = await createTestDb();
  const image = await readImage();
  await db.transaction((tx) => putBackSamples(tx, image));
  const [org] = await db.select().from(orgs).where(eq(orgs.name, "Northline Kitting & Assembly"));
  orgId = org.id;
  const [owner] = await db.select().from(users).where(eq(users.email, "owner@kitwise.demo"));
  actor = { orgId, userId: owner.id };
  const [loc] = await db
    .select()
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.code, "MAIN")));
  main = loc.id;
  for (const i of await db.select({ id: items.id, sku: items.sku }).from(items).where(eq(items.orgId, orgId))) sku[i.sku] = i.id;
}, 120_000);

/** A confirmed order for one stocked item, and a draft shipment of it. */
async function draftShipment(qty = 1) {
  const result = (await db.execute(
    sql`select t.item_id from inventory_transactions t join items i on i.id = t.item_id where t.org_id = ${orgId} and t.location_id = ${main} and i.type = 'buy' and i.track_lots = false group by t.item_id having sum(t.qty) >= 10 order by t.item_id limit 1`,
  )) as unknown as { rows: { item_id: string }[] };
  const [stocked] = result.rows;
  const [cust] = await db.select().from(customers).where(eq(customers.orgId, orgId)).limit(1);
  const order = await createOrder(db, actor, { customerId: cust.id, orderDate: today(), lines: [{ itemId: stocked.item_id, qty, unitPrice: 50 }] });
  await db.update(customers).set({ creditHold: false, creditLimit: 0 }).where(eq(customers.id, cust.id));
  await confirmOrder(db, actor, order.id, { overrideCredit: true });
  const [line] = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, order.id));
  const s = await createShipment(db, actor, { orderId: order.id, lines: [{ orderLineId: line.id, qty, locationId: main }] });
  return { order, shipment: s, customer: cust, itemId: stocked.item_id };
}

describe("seals and roles", () => {
  it("seals keys so only this server opens them", () => {
    const sealed = seal("EZTK-secret");
    expect(sealed).not.toContain("EZTK");
    expect(unseal(sealed)).toBe("EZTK-secret");
    // One bit changed in the sealed data: the tag no longer matches.
    const [v, iv, tag, data] = sealed.split(".");
    const bytes = Buffer.from(data, "base64url");
    bytes[0] ^= 1;
    expect(unseal([v, iv, tag, bytes.toString("base64url")].join("."))).toBeNull();
  });

  it("lets the accountant look everywhere and change only the books", () => {
    expect(can("accountant", "books.edit")).toBe(true);
    expect(can("accountant", "sales.edit")).toBe(false);
    expect(can("accountant", "inventory.edit")).toBe(false);
    expect(can("accountant", "documents.edit")).toBe(false);
    expect(can("accountant", "notes.add")).toBe(true);
    expect(can("readonly", "views.edit")).toBe(false);
    expect(can("readonly", "notes.add")).toBe(false);
    expect(lookOnly("accountant")).toBe("books");
    expect(lookOnly("readonly")).toBe("all");
    expect(lookOnly("office")).toBeNull();
  });
});

describe("labels", () => {
  it("names services and countries the way people read them", () => {
    expect(serviceLabel("USPS", "GroundAdvantage")).toBe("Ground Advantage");
    expect(serviceLabel("FedEx", "FEDEX_GROUND")).toBe("Ground");
    expect(countryCode("United States")).toBe("US");
    expect(countryCode("ca")).toBe("CA");
  });

  it("prices sample labels by weight and distance", () => {
    const near = sampleRates(32, "48201", "48226");
    const far = sampleRates(32, "48201", "94105");
    const heavy = sampleRates(320, "48201", "94105");
    expect(near[0].amount).toBeLessThan(far[0].amount);
    expect(heavy[0].amount).toBeGreaterThan(far[0].amount);
    expect(far.map((r) => r.amount)).toEqual([...far.map((r) => r.amount)].sort((a, b) => a - b));
  });

  it("buys a sample label on a sample company: tracking on the shipment, cost in the books, the customer's freight", async () => {
    expect(await labelMode(db, orgId)).toBe("sample");
    const { shipment } = await draftShipment(2);
    const parcel = { weightLb: 3, length: 12, width: 10, height: 8 };
    const quote = await quoteLabel(db, actor, shipment.id, parcel);
    expect(quote.rates.length).toBeGreaterThan(2);
    const postageBefore = await balanceOfSubtype(db, orgId, "postage_payable");
    const label = await buyLabel(db, actor, { shipmentId: shipment.id, rateId: quote.rates[0].id, parcel, chargeCustomer: true });
    const [s] = await db.select().from(shipments).where(eq(shipments.id, shipment.id));
    expect(s.tracking).toBe(label.trackingCode);
    expect(Number(s.freightCharge)).toBeCloseTo(Number(label.rate), 2);
    expect(await balanceOfSubtype(db, orgId, "postage_payable")).toBeCloseTo(postageBefore + Number(label.rate), 2);
    await expect(quoteLabel(db, actor, shipment.id, parcel)).rejects.toThrow(/already has a label/);
    // Voiding takes it off the books, off the freight and off the shipment.
    await voidLabel(db, actor, label.id);
    const [after] = await db.select().from(shipments).where(eq(shipments.id, shipment.id));
    expect(after.tracking).toBeNull();
    expect(Number(after.freightCharge)).toBe(0);
    expect(await balanceOfSubtype(db, orgId, "postage_payable")).toBeCloseTo(postageBefore, 2);
  });

  it("emails the tracking once when the shipment goes, and keeps it unsent without an email provider", async () => {
    const { shipment, customer } = await draftShipment(1);
    await db.update(customers).set({ email: "receiving@buyer.example" }).where(eq(customers.id, customer.id));
    await db.delete(contacts).where(and(eq(contacts.partyId, customer.id), eq(contacts.orgId, orgId)));
    const parcel = { weightLb: 1, length: 8, width: 6, height: 4 };
    const quote = await quoteLabel(db, actor, shipment.id, parcel);
    await buyLabel(db, actor, { shipmentId: shipment.id, rateId: quote.rates[0].id, parcel, notifyCustomer: true });
    expect(await notifyShipped(db, actor, shipment.id, null)).toBeNull();
    await shipShipment(db, actor, shipment.id);
    const sent = await notifyShipped(db, actor, shipment.id, null);
    expect(sent).toEqual({ to: "receiving@buyer.example", sent: false });
    expect(await notifyShipped(db, actor, shipment.id, null)).toBeNull();
    const [msg] = await db.select().from(messages).where(and(eq(messages.entityId, shipment.id), eq(messages.kind, "shipment")));
    expect(msg.subject).toMatch(/has shipped/);
    expect(msg.status).toBe("unsent");
  });

  it("buys through EasyPost on a company of its own: rates, the label, tracking updates signed by EasyPost", async () => {
    const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
    // A company that is not a sample may connect; the sample marker comes off for this test and goes back after.
    await db.update(orgs).set({ settings: { ...org.settings, demoBuiltOn: undefined } }).where(eq(orgs.id, orgId));
    try {
      let refunds = 0;
      const ep = fakeFetch((c) => {
        if (c.url.endsWith("/addresses?page_size=1")) return { body: { addresses: [] } };
        if (c.url.endsWith("/shipments") && c.method === "POST") {
          const body = JSON.parse(c.body);
          expect(body.shipment.parcel.weight).toBe(48);
          expect(body.shipment.options.label_format).toBe("PDF");
          return { body: { id: "shp_1", mode: "test", rates: [{ id: "rate_b", carrier: "UPS", service: "Ground", rate: "11.40", currency: "USD", delivery_days: 3 }, { id: "rate_a", carrier: "USPS", service: "GroundAdvantage", rate: "7.85", currency: "USD", delivery_days: 4 }] } };
        }
        if (c.url.endsWith("/shipments/shp_1/buy")) {
          expect(JSON.parse(c.body)).toEqual({ rate: { id: "rate_a" } });
          return {
            body: {
              id: "shp_1",
              mode: "production",
              tracking_code: "9400111899223197428490",
              selected_rate: { id: "rate_a", carrier: "USPS", service: "GroundAdvantage", rate: "7.85", currency: "USD" },
              postage_label: { label_url: "https://easypost-files.example/label.png", label_pdf_url: "https://easypost-files.example/label.pdf" },
              tracker: { public_url: "https://track.easypost.com/abc", status: "pre_transit" },
            },
          };
        }
        if (c.url.endsWith("/shipments/shp_1/refund")) return { body: { id: "shp_1", refund_status: ++refunds > 1 ? "rejected" : "submitted" } };
        return { status: 404, body: { error: { code: "NOT_FOUND", message: "Not found" } } };
      });
      const auth = (c: Call) => c.headers.authorization;
      await expect(connectEasypost(db, actor, "short", ep.fn)).rejects.toThrow(/whole API key/);
      const conn = await connectEasypost(db, actor, "EZTKexample1234567890", ep.fn);
      expect(conn.config).toMatchObject({ keyEnd: "7890" });
      expect(auth(ep.calls[0])).toBe(`Basic ${Buffer.from("EZTKexample1234567890:").toString("base64")}`);
      expect(await labelMode(db, orgId)).toBe("easypost");
      const [stored] = await db.select().from(integrations).where(and(eq(integrations.orgId, orgId), eq(integrations.kind, "easypost")));
      expect(stored.secretSealed).not.toContain("EZTK");
      const { shipment } = await draftShipment(1);
      const parcel = { weightLb: 3, length: 0, width: 0, height: 0 };
      const quote = await quoteLabel(db, actor, shipment.id, parcel, ep.fn);
      expect(quote.rates.map((r) => r.id)).toEqual(["rate_a", "rate_b"]);
      expect(quote.rates[0].service).toBe("Ground Advantage");
      const label = await buyLabel(db, actor, { shipmentId: shipment.id, providerShipmentId: quote.providerShipmentId, rateId: "rate_a", parcel }, ep.fn);
      expect(label).toMatchObject({ provider: "easypost", trackingCode: "9400111899223197428490", labelUrl: "https://easypost-files.example/label.pdf", test: false });
      const [entry] = await db.select().from(journalEntries).where(and(eq(journalEntries.sourceType, "label"), eq(journalEntries.sourceId, label.id)));
      expect(entry.event).toBe("shipping.label");
      // EasyPost's call: signed with the secret we gave it, keyed by the address only it knows.
      const secret = conn.secrets!.webhookSecret;
      const body = JSON.stringify({ id: "evt_1", description: "tracker.updated", result: { tracking_code: label.trackingCode, status: "in_transit", est_delivery_date: "2026-12-12T00:00:00Z" } });
      expect(verifyEasypostSignature(easypostSignature(body, secret), body, secret)).toBe(true);
      expect(verifyEasypostSignature(easypostSignature(body, "wrong"), body, secret)).toBe(false);
      expect(await applyTracking(db, orgId, JSON.parse(body).result)).toBe(shipment.id);
      const [tracked] = await db.select().from(shipmentLabels).where(eq(shipmentLabels.id, label.id));
      expect(tracked.trackingStatus).toBe("in_transit");
      await expect(voidLabel(db, actor, label.id, ep.fn)).rejects.toThrow(/scanned/);
      await db.update(shipmentLabels).set({ trackingStatus: "pre_transit" }).where(eq(shipmentLabels.id, label.id));
      expect(await voidLabel(db, actor, label.id, ep.fn)).toEqual({ status: "requested" });
      // A refund the carrier refuses is kept on the label, and its cost stays in the books.
      const second = await draftShipment(1);
      const again = await quoteLabel(db, actor, second.shipment.id, parcel, ep.fn);
      const label2 = await buyLabel(db, actor, { shipmentId: second.shipment.id, providerShipmentId: again.providerShipmentId, rateId: "rate_a", parcel }, ep.fn);
      await expect(voidLabel(db, actor, label2.id, ep.fn)).rejects.toThrow(/refused/);
      const [refused] = await db.select().from(shipmentLabels).where(eq(shipmentLabels.id, label2.id));
      expect(refused.status).toBe("void_refused");
      expect(await db.select().from(journalEntries).where(and(eq(journalEntries.sourceType, "label"), eq(journalEntries.sourceId, label2.id)))).toHaveLength(1);
    } finally {
      await db.delete(integrations).where(eq(integrations.orgId, orgId));
      await db.update(orgs).set({ settings: org.settings }).where(eq(orgs.id, orgId));
    }
  });
});

describe("the accountant's export", () => {
  it("sums the month to one balanced journal, with customers and vendors on receivables and payables", async () => {
    const from = `${today().slice(0, 7)}-01`;
    const raw = await periodLines(db, orgId, "2000-01-01", today());
    expect(raw.length).toBeGreaterThan(50);
    expect(raw.some((l) => l.subtype === "accounts_receivable" && l.party)).toBe(true);
    const sum = toCents(summarize(raw, from, today()));
    const debit = sum.reduce((s, l) => s + l.debit, 0);
    const credit = sum.reduce((s, l) => s + l.credit, 0);
    expect(Math.round(debit * 100)).toBe(Math.round(credit * 100));
    expect(new Set(sum.map((l) => l.journal)).size).toBe(1);
    const ar = sum.filter((l) => l.subtype === "accounts_receivable");
    expect(ar.every((l) => l.party)).toBe(true);
  });

  it("writes QuickBooks Online's and Xero's import shapes, our accounts named as theirs", async () => {
    const raw = await periodLines(db, orgId, "2000-01-01", today());
    const lines = toCents(raw).slice(0, 40);
    const cash = lines.find((l) => l.subtype === "cash")!;
    const qbo = quickbooksCsv(lines, { [cash.accountId]: "Checking" }).split("\r\n");
    expect(qbo[0]).toBe("Journal No.,Journal Date,Account Name,Debits,Credits,Description,Name");
    expect(qbo.some((r) => r.includes(",Checking,"))).toBe(true);
    expect(qbo[1]).toMatch(/^JE-\d+,\d{2}\/\d{2}\/\d{4},/);
    const xero = xeroCsv(lines, { [cash.accountId]: "090" }, { taxRate: "Tax Exempt", dayFirst: false }).split("\r\n");
    expect(xero[0]).toBe("*Narration,*Date,Description,*AccountCode,*TaxRate,*Amount,TrackingName1,TrackingOption1,TrackingName2,TrackingOption2");
    // Each journal nets to zero: positive amounts are debits.
    const byJournal = new Map<string, number>();
    for (const row of xero.slice(1).filter(Boolean)) {
      const cells = row.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, ""));
      byJournal.set(cells[0], (byJournal.get(cells[0]) ?? 0) + Number(cells[5]));
    }
    for (const v of byJournal.values()) expect(Math.abs(v)).toBeLessThan(0.005);
  });

  it("names the file and says which accounts still go out under our own names", async () => {
    const out = await accountantExport(db, orgId, { from: "2000-01-01", to: today(), format: "qbo" });
    expect(out.filename).toMatch(/^journal-2000-01-01-to-.*-qbo\.csv$/);
    expect(out.unmapped.length).toBeGreaterThan(0);
    const [cashAcct] = await db.select().from(accounts).where(and(eq(accounts.orgId, orgId), eq(accounts.subtype, "cash")));
    const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
    await db.update(orgs).set({ settings: { ...org.settings, accountantExport: { map: { [cashAcct.id]: "Checking" } } } }).where(eq(orgs.id, orgId));
    const mapped = await accountantExport(db, orgId, { from: "2000-01-01", to: today(), format: "qbo" });
    expect(mapped.unmapped.find((u) => u.code === cashAcct.code)).toBeUndefined();
    expect(mapped.body).toContain(",Checking,");
    const [jl] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(journalLines).where(eq(journalLines.orgId, orgId));
    const detail = await accountantExport(db, orgId, { from: "2000-01-01", to: today(), format: "csv", detail: true });
    expect(detail.lines).toBeLessThanOrEqual(jl.n);
  });
});

describe("the customer portal", () => {
  it("signs a customer in once with a link, and only while the portal is on and the address is theirs", async () => {
    const [cust] = await db.select().from(customers).where(eq(customers.orgId, orgId)).limit(1);
    await db.update(customers).set({ email: "ap@portal-buyer.example", active: true }).where(eq(customers.id, cust.id));
    const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
    await db.update(orgs).set({ settings: { ...org.settings, portal: { enabled: false } } }).where(eq(orgs.id, orgId));
    expect(await requestPortalLinks(db, "AP@portal-buyer.example", null)).toBe(0);
    await db.update(orgs).set({ settings: { ...org.settings, portal: { enabled: true } } }).where(eq(orgs.id, orgId));
    expect(await requestPortalLinks(db, "AP@portal-buyer.example", null)).toBe(1);
    const [sent] = await db.select().from(messages).where(and(eq(messages.orgId, orgId), eq(messages.kind, "portal"))).orderBy(desc(messages.createdAt)).limit(1);
    expect(sent.to).toBe("ap@portal-buyer.example");
    await expect(requestPortalLinks(db, "not an email", null)).rejects.toThrow(/email address/);

    const { token } = await createPortalLink(db, { orgId, customerId: cust.id, email: "ap@portal-buyer.example" });
    expect((await peekPortalLink(db, token))?.usable).toBe(true);
    const who = await redeemPortalLink(db, token);
    expect(who).toEqual({ orgId, customerId: cust.id, email: "ap@portal-buyer.example" });
    expect(await redeemPortalLink(db, token)).toBeNull();
    const cookie = portalCookieFor(who!);
    expect(readPortalToken(cookie.value)?.customerId).toBe(cust.id);
    expect(readPortalToken(cookie.value.slice(0, -3) + "xyz")).toBeNull();
    expect((await portalWho(db, cookie.value))?.customer.id).toBe(cust.id);
    // The address leaving the customer ends the session.
    await db.update(customers).set({ email: "someone.else@portal-buyer.example" }).where(eq(customers.id, cust.id));
    expect(await portalWho(db, cookie.value)).toBeNull();
    const preview = portalCookieFor({ orgId, customerId: cust.id, email: "owner@kitwise.demo", preview: true });
    expect((await portalWho(db, preview.value))?.preview).toBe(true);
  });

  it("shows the customer its orders, shipments and invoices, and takes a PO as a draft order with the file", async () => {
    const [cust] = await db.select().from(customers).where(eq(customers.orgId, orgId)).limit(1);
    const o = await portalOverview(db, orgId, cust.id);
    expect(o.orders.length).toBeGreaterThan(0);
    expect(o.statement).toMatch(/^\/d\//);
    const order = await submitPortalPo(db, { orgId, customerId: cust.id, email: "someone.else@portal-buyer.example" }, { poNumber: "PO-7781", neededBy: null, note: "Rush", file: { name: "po-7781.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.4 test") } });
    expect(order).toMatchObject({ status: "draft", source: "portal", customerPo: "PO-7781" });
    const [file] = await db.select().from(attachments).where(and(eq(attachments.entityType, "order"), eq(attachments.entityId, order.id)));
    expect(file).toMatchObject({ kind: "customer-po", filename: "po-7781.pdf" });
    await expect(submitPortalPo(db, { orgId, customerId: cust.id, email: "x@y.example" }, { poNumber: "PO-7781", file: { name: "a.pdf", type: "application/pdf", data: Buffer.from("x") } })).rejects.toThrow(/already with us/);
    await expect(confirmOrder(db, actor, order.id)).rejects.toThrow(/Add the lines/);
    expect((await ordersFromOutside(db, orgId)).some((x) => x.id === order.id)).toBe(true);
  });
});

describe("orders from the web", () => {
  it("takes an order on the order page: a draft, the customer added with a contact, a second press makes nothing new", async () => {
    const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
    await db.update(orgs).set({ settings: { ...org.settings, orderPage: { enabled: true, key: "testpage123", showStock: true } } }).where(eq(orgs.id, orgId));
    const offered = Object.entries(sku).slice(0, 3).map(([, id]) => id);
    await db.update(items).set({ soldOnline: true, salesPrice: 12.5 }).where(sql`${items.id} in (${sql.join(offered.map((i) => sql`${i}`), sql`, `)})`);
    const page = await orderPageFor(db, "testpage123");
    expect(page?.products.length).toBeGreaterThanOrEqual(3);
    expect(page?.products[0].available).not.toBeNull();
    expect(await orderPageFor(db, "wrongkey123")).toBeNull();
    const input = { email: "New.Buyer@shop.example", name: "Sam Lee", company: "Lee Cabinets", phone: "555-0100", address: { line1: "1 Main St", city: "Troy", state: "MI", postalCode: "48083", country: "US" }, lines: [{ itemId: offered[0], qty: 4 }], nonce: "abc-123" };
    const first = await placeWebOrder(db, "testpage123", input, null);
    expect(first.order).toMatchObject({ status: "draft", source: "web" });
    const [cust] = await db.select().from(customers).where(eq(customers.id, first.order.customerId));
    expect(cust).toMatchObject({ name: "Lee Cabinets", email: "new.buyer@shop.example" });
    const [contact] = await db.select().from(contacts).where(eq(contacts.partyId, cust.id));
    expect(contact.name).toBe("Sam Lee");
    const again = await placeWebOrder(db, "testpage123", input, null);
    expect(again).toMatchObject({ duplicate: true });
    expect(again.order.id).toBe(first.order.id);
    const second = await placeWebOrder(db, "testpage123", { ...input, nonce: "abc-124", lines: [{ itemId: offered[1], qty: 1 }] }, null);
    expect(second.order.customerId).toBe(cust.id);
    await expect(placeWebOrder(db, "testpage123", { ...input, nonce: "n3", lines: [{ itemId: offered[0], qty: 0 }] }, null)).rejects.toThrow(/quantity/);
    const notOffered = Object.values(sku).find((id) => !offered.includes(id))!;
    await expect(placeWebOrder(db, "testpage123", { ...input, nonce: "n4", lines: [{ itemId: notOffered, qty: 1 }] }, null)).rejects.toThrow(/no longer offered/);
  });

  it("counts open and waiting web orders against what can be promised", async () => {
    const itemId = Object.values(sku)[0];
    const before = (await availableToSell(db, orgId, [itemId])).get(itemId)!;
    const [cust] = await db.select().from(customers).where(eq(customers.orgId, orgId)).limit(1);
    await createOrder(db, actor, { customerId: cust.id, orderDate: today(), lines: [{ itemId, qty: 1 }], source: "api", externalRef: "avail-test" });
    const after = (await availableToSell(db, orgId, [itemId])).get(itemId)!;
    expect(after).toBe(Math.max(0, before - 1));
  });

  it("matches an outside customer by email on a contact before adding one", async () => {
    const [cust] = await db.select().from(customers).where(eq(customers.orgId, orgId)).limit(1);
    await db.insert(contacts).values({ orgId, partyType: "customer", partyId: cust.id, name: "Pat Buyer", email: "pat@contact-match.example" });
    const r = await findOrCreateWebCustomer(db, actor, { email: "PAT@contact-match.example" });
    expect(r).toMatchObject({ created: false });
    expect(r.customer.id).toBe(cust.id);
  });
});

describe("Shopify", () => {
  it("reads store addresses and checks Shopify's signature", () => {
    expect(shopDomain("Acme-Store")).toBe("acme-store.myshopify.com");
    expect(shopDomain("https://acme-store.myshopify.com/admin/orders")).toBe("acme-store.myshopify.com");
    expect(() => shopDomain("acme.com")).toThrow(/myshopify/);
    const body = '{"id":1}';
    expect(verifyShopifySignature(shopifySignature(body, "s3cret"), body, "s3cret")).toBe(true);
    expect(verifyShopifySignature(shopifySignature(body, "other"), body, "s3cret")).toBe(false);
  });

  it("connects, matches products by SKU, takes an order once and sends stock back against what Shopify had", async () => {
    const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
    await db.update(orgs).set({ settings: { ...org.settings, demoBuiltOn: undefined } }).where(eq(orgs.id, orgId));
    const ourSku = Object.keys(sku)[0];
    const levels = new Map<string, number>([["gid://shopify/InventoryItem/501", 3]]);
    const shop = fakeFetch((c) => {
      if (c.url.endsWith("/admin/oauth/access_token")) {
        const form = new URLSearchParams(c.body);
        expect(form.get("grant_type")).toBe("client_credentials");
        return form.get("client_secret") === "shpss_good" ? { body: { access_token: "shpca_token", scope: "read_orders", expires_in: 86399 } } : { status: 400, body: { error: "invalid_client" } };
      }
      expect(c.headers["x-shopify-access-token"]).toBe("shpca_token");
      expect(c.url).toContain("/admin/api/2026-10/graphql.json");
      const { query, variables } = JSON.parse(c.body) as { query: string; variables: Record<string, unknown> };
      if (query.includes("KitwiseShop")) return { body: { data: { shop: { name: "Northline Store", currencyCode: "USD" }, locations: { nodes: [{ id: "gid://shopify/Location/9", name: "Warehouse", isActive: true }] } } } };
      if (query.includes("KitwiseVariants")) {
        // Parts are asked for forty at a time: the store answers with ours only when it is among them.
        const asked = String(variables.q).includes(`sku:"${ourSku}"`);
        return { body: { data: { productVariants: { nodes: asked ? [{ id: "gid://shopify/ProductVariant/77", sku: ourSku, inventoryItem: { id: "gid://shopify/InventoryItem/501" } }] : [] } } } };
      }
      if (query.includes("KitwiseLevels")) {
        const ids = variables.ids as string[];
        return { body: { data: { nodes: ids.map((id) => ({ id, inventoryLevel: { quantities: [{ name: "available", quantity: levels.get(id) ?? 0 }] } })) } } };
      }
      if (query.includes("KitwiseSet")) {
        const q = (variables.input as { quantities: { inventoryItemId: string; quantity: number; changeFromQuantity: number }[] }).quantities;
        for (const x of q) {
          expect(x.changeFromQuantity).toBe(levels.get(x.inventoryItemId));
          levels.set(x.inventoryItemId, x.quantity);
        }
        return { body: { data: { inventorySetQuantities: { inventoryAdjustmentGroup: { id: "g1" }, userErrors: [] } } } };
      }
      return { status: 400, body: { errors: [{ message: "unexpected" }] } };
    });
    try {
      await expect(connectShopify(db, actor, { shop: "northline-test", clientId: "cid", clientSecret: "shpss_bad" }, shop.fn)).rejects.toThrow(/did not accept/);
      expect(await db.select().from(integrations).where(and(eq(integrations.orgId, orgId), eq(integrations.kind, "shopify")))).toHaveLength(0);
      const r = await connectShopify(db, actor, { shop: "northline-test", clientId: "cid", clientSecret: "shpss_good" }, shop.fn);
      expect(r.matched).toBe(1);
      expect(r.conn?.config).toMatchObject({ shop: "northline-test.myshopify.com", shopName: "Northline Store", locationId: "gid://shopify/Location/9" });
      const synced = await syncShopifyStock(db, orgId, {}, shop.fn);
      const want = (await availableToSell(db, orgId, [sku[ourSku]])).get(sku[ourSku])!;
      expect(synced.sent + synced.unchanged).toBe(1);
      expect(levels.get("gid://shopify/InventoryItem/501")).toBe(want);
      const [link] = await db.select().from(shopLinks).where(eq(shopLinks.orgId, orgId));
      expect(Number(link.lastQty ?? want)).toBe(want);

      const order: ShopifyOrder = {
        id: 820982911946154500,
        name: "#1001",
        email: "jo@retail-buyer.example",
        created_at: `${today()}T10:00:00-05:00`,
        financial_status: "paid",
        currency: "USD",
        total_tax: "3.20",
        billing_address: { name: "Jo Park", company: null, address1: "9 Elm St", city: "Ann Arbor", province_code: "MI", zip: "48104", country_code: "US" },
        shipping_address: { name: "Jo Park", address1: "9 Elm St", city: "Ann Arbor", province_code: "MI", zip: "48104", country_code: "US" },
        line_items: [
          { id: 1, variant_id: 77, sku: ourSku, title: "Our product", quantity: 2, price: "20.00", discount_allocations: [{ amount: "4.00" }] },
          { id: 2, variant_id: 99, sku: null, title: "Gift wrap", quantity: 1, price: "3.00" },
        ],
        shipping_lines: [{ price: "8.50" }],
      };
      const got = await receiveShopifyOrder(db, orgId, order, "evt-1");
      expect("order" in got && got.order).toBeTruthy();
      const created = (got as { order: typeof salesOrders.$inferSelect }).order;
      expect(created).toMatchObject({ source: "shopify", externalRef: "820982911946154500", customerPo: "#1001", status: "draft" });
      expect(Number(created.freight)).toBe(8.5);
      expect(created.internalNotes).toMatch(/Gift wrap/);
      const [line] = await db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, created.id));
      expect(Number(line.unitPrice)).toBe(18);
      expect(await receiveShopifyOrder(db, orgId, order, "evt-1")).toMatchObject({ duplicate: true });
      expect(await receiveShopifyOrder(db, orgId, order, "evt-2")).toMatchObject({ duplicate: true });
      const [evt] = await db.select().from(inboundEvents).where(and(eq(inboundEvents.orgId, orgId), eq(inboundEvents.eventId, "evt-2")));
      expect(evt.status).toBe("skipped");
    } finally {
      await db.delete(shopLinks).where(eq(shopLinks.orgId, orgId));
      await db.delete(integrations).where(eq(integrations.orgId, orgId));
      await db.update(orgs).set({ settings: org.settings }).where(eq(orgs.id, orgId));
    }
  });
});

describe("the API and webhooks", () => {
  const call = (method: string, path: string, key: string | null, body?: unknown) =>
    handleApi(
      new Request(`http://localhost/api/v1${path}`, { method, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }),
      method,
      path.split("?")[0].split("/").filter(Boolean),
      db,
    );

  it("answers only to a live key, pages lists, and logs each call", async () => {
    const { key } = await createApiKey(db, actor, { name: "Test system", access: "write" });
    expect(key).toMatch(/^kw_live_/);
    expect((await call("GET", "/customers", null)).status).toBe(401);
    expect((await call("GET", "/customers", "kw_live_nottherealkeyatall123")).status).toBe(401);
    const first = await call("GET", "/customers?limit=2", key);
    expect(first.status).toBe(200);
    const page1 = (await first.json()) as { data: { id: string }[]; has_more: boolean; next_cursor: string };
    expect(page1.data).toHaveLength(2);
    expect(page1.has_more).toBe(true);
    const page2 = (await (await call("GET", `/customers?limit=2&cursor=${page1.next_cursor}`, key)).json()) as { data: { id: string }[] };
    expect(page2.data[0].id).not.toBe(page1.data[0].id);
    expect((await call("GET", "/customers?cursor=nonsense", key)).status).toBe(400);
    const row = await keyFor(db, `Bearer ${key}`);
    const [logged] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(apiRequests).where(eq(apiRequests.keyId, row!.id));
    expect(logged.n).toBeGreaterThanOrEqual(3);
    expect((await call("GET", "/nothing-here", key)).status).toBe(404);
    expect((await call("GET", "/openapi.json", null)).status).toBe(200);
  });

  it("places an order by SKU for a customer known by email, once per external_ref, and refuses what it cannot do", async () => {
    const { key } = await createApiKey(db, actor, { name: "Shop", access: "write" });
    const ourSku = Object.keys(sku)[1];
    const body = { customer: { email: "api.buyer@example.com", company: "API Buyer Co" }, customer_po: "A-1", external_ref: "ext-1", lines: [{ sku: ourSku, qty: 3, unit_price: 9.5 }] };
    const made = await call("POST", "/orders", key, body);
    expect(made.status).toBe(201);
    const order = (await made.json()) as { id: string; number: string; source: string; status: string; lines: { sku: string; qty: number }[] };
    expect(order).toMatchObject({ source: "api", status: "draft" });
    expect(order.lines[0]).toMatchObject({ sku: ourSku, qty: 3 });
    const again = await call("POST", "/orders", key, body);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { id: string }).id).toBe(order.id);
    expect((await call("POST", "/orders", key, { ...body, external_ref: "ext-2", lines: [{ sku: "NO-SUCH-SKU", qty: 1 }] })).status).toBe(422);
    expect((await call("POST", "/orders", key, { lines: [] })).status).toBe(422);
    const notJson = await handleApi(new Request("http://localhost/api/v1/orders", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: "x" }), "POST", ["orders"], db);
    expect(notJson.status).toBe(415);
    const { key: readKey, row } = await createApiKey(db, actor, { name: "Reader", access: "read" });
    expect((await call("POST", "/orders", readKey, body)).status).toBe(403);
    expect((await call("GET", `/orders/${order.id}`, readKey)).status).toBe(200);
    await revokeApiKey(db, actor, row.id);
    expect((await call("GET", "/orders", readKey)).status).toBe(401);
    const stock = (await (await call("GET", `/stock?sku=${encodeURIComponent(ourSku)}`, key)).json()) as { data: { sku: string; available: number }[] };
    expect(stock.data[0].sku).toBe(ourSku);
  });

  it("sends a signed webhook when an order is confirmed, and tries again when the receiver fails", async () => {
    const { secret } = await createEndpoint(db, actor, { url: "https://hooks.example/kitwise", events: ["order.confirmed"] });
    const [cust] = await db.select().from(customers).where(eq(customers.orgId, orgId)).limit(1);
    const order = await createOrder(db, actor, { customerId: cust.id, orderDate: today(), lines: [{ itemId: Object.values(sku)[2], qty: 1, unitPrice: 10 }] });
    await confirmOrder(db, actor, order.id, { overrideCredit: true });
    const [queued] = await db.select().from(webhookDeliveries).where(and(eq(webhookDeliveries.orgId, orgId), eq(webhookDeliveries.eventType, "order.confirmed"))).orderBy(desc(webhookDeliveries.createdAt));
    expect((queued.payload as { data: { number: string } }).data.number).toBe(order.number);
    let answer = 500;
    const receiver = fakeFetch((c) => {
      const sig = c.headers["kitwise-signature"];
      const t = Number(/t=(\d+)/.exec(sig)![1]);
      expect(sig).toBe(signWebhook(c.body, secret, t));
      expect(c.headers["kitwise-event-type"]).toBe("order.confirmed");
      return { status: answer, body: {} };
    });
    await deliverDue(db, { orgId }, receiver.fn);
    const [failed] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, queued.id));
    expect(failed).toMatchObject({ status: "pending", attempts: 1, responseCode: 500 });
    expect(failed.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 30_000);
    await db.update(webhookDeliveries).set({ nextAttemptAt: new Date() }).where(eq(webhookDeliveries.id, queued.id));
    answer = 200;
    await deliverDue(db, { orgId }, receiver.fn);
    const [done] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, queued.id));
    expect(done).toMatchObject({ status: "delivered", attempts: 2 });
    await expect(createEndpoint(db, actor, { url: "http://hooks.example/x", events: ["order.confirmed"] })).rejects.toThrow(/https/);
  });
});

describe("the practice copy and the export", () => {
  it("leaves connections, keys and the outward pages behind in a practice copy, whose keys start kw_test_", async () => {
    const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
    await db.update(orgs).set({ settings: { ...org.settings, portal: { enabled: true }, orderPage: { enabled: true, key: "realpage123" } } }).where(eq(orgs.id, orgId));
    await db.insert(integrations).values({ orgId, kind: "easypost", config: { keyEnd: "1234" }, secretSealed: seal('{"apiKey":"EZAKx"}') });
    const copy = await createPracticeOrg(db, actor);
    const [copied] = await db.select().from(orgs).where(eq(orgs.id, copy.id));
    expect(copied.settings.portal?.enabled).toBe(false);
    expect(copied.settings.orderPage?.enabled).toBe(false);
    expect(copied.settings.orderPage?.key).toBeUndefined();
    expect(await db.select().from(integrations).where(eq(integrations.orgId, copy.id))).toHaveLength(0);
    const { key } = await createApiKey(db, { orgId: copy.id, userId: actor.userId }, { name: "Sandbox", access: "write" });
    expect(key).toMatch(/^kw_test_/);
    await db.delete(integrations).where(eq(integrations.orgId, orgId));
  });

  it("exports the new records but not the sign-in links or the call logs", () => {
    const names = orgTables().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["integrations", "shipment_labels", "api_keys", "webhook_endpoints"]));
    for (const n of ["portal_links", "api_requests", "webhook_deliveries", "inbound_events"]) expect(names).not.toContain(n);
  });
});
