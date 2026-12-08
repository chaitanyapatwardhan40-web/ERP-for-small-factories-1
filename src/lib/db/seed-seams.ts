/**
 * The seams in the sample companies: labels on the factory's recent parcels
 * with tracking as far as each has got, the customer portal switched on, the
 * wholesaler's order page with a few products and the orders it took, one
 * order from Shopify, and an accountant's login in every company.
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "./index";
import { customers, items, memberships, orgs, shipmentLabels, shipments, users } from "./schema";
import { registerUser } from "@/modules/platform/service";
import { postEvent } from "@/modules/books/service";
import { createOrder } from "@/modules/sales/service";
import { findOrCreateWebCustomer } from "@/modules/webshop/service";
import { sampleRates } from "@/modules/labels/sample";
import { addDays, round4, today } from "@/lib/money";
import type { DemoUsers } from "./seed-more";

let seed = 66;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const digits = (n: number) => Array.from({ length: n }, () => Math.floor(rnd() * 10)).join("");
const trackingFor = (carrier: string) => (carrier === "UPS" ? `1Z${digits(3)}E${digits(2)}03${digits(8)}` : carrier === "FedEx" ? digits(12) : `9400${digits(18)}`);

async function orgByName(db: DbOrTx, name: string) {
  const [o] = await db.select().from(orgs).where(eq(orgs.name, name));
  return o;
}

export async function seedSeams(db: DbOrTx, u: DemoUsers) {
  // An accountant who looks at every sample company and works only in the books.
  const [had] = await db.select().from(users).where(eq(users.email, "accountant@kitwise.demo"));
  const accountant = had ?? (await registerUser(db, { email: "accountant@kitwise.demo", name: "Ruth Okafor", password: "kitwise-demo" }));
  const samples = await db.select({ id: orgs.id }).from(orgs).where(inArray(orgs.name, ["Northline Kitting & Assembly", "Tidewater Restaurant Supply", "Brightline Electric", "Second Street Coffee"]));
  for (const o of samples) await db.insert(memberships).values({ orgId: o.id, userId: accountant.id, role: "accountant" }).onConflictDoNothing();

  // The factory's last parcels went out on labels bought here: tracking as far as each has got.
  const northline = await orgByName(db, "Northline Kitting & Assembly");
  const fromZip = northline.settings.company?.address?.postalCode;
  const parcels = await db
    .select({ s: shipments, zip: sql<string | null>`coalesce(${customers.shippingAddress}->>'postalCode', ${customers.billingAddress}->>'postalCode')` })
    .from(shipments)
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .where(and(eq(shipments.orgId, northline.id), eq(shipments.status, "shipped"), isNotNull(shipments.shippedAt), inArray(shipments.carrier, ["UPS", "FedEx"])))
    .orderBy(desc(shipments.shippedAt))
    .limit(10);
  for (const { s, zip } of parcels) {
    const weightOz = round4((4 + Math.floor(rnd() * 30)) * 16);
    const rates = sampleRates(weightOz, fromZip, zip ?? undefined).filter((r) => r.carrier === s.carrier || r.carrier === "USPS");
    const rate = rates[Math.floor(rnd() * Math.min(2, rates.length))] ?? rates[0];
    const shipped = s.shippedAt!;
    const day = shipped.toISOString().slice(0, 10);
    const age = Math.round((new Date(`${today()}T12:00:00Z`).getTime() - shipped.getTime()) / 86_400_000);
    const status = age > rate.days ? "delivered" : age >= 1 ? "in_transit" : "pre_transit";
    const [label] = await db
      .insert(shipmentLabels)
      .values({
        orgId: northline.id,
        shipmentId: s.id,
        provider: "sample",
        carrier: rate.carrier,
        service: rate.service,
        rate: rate.amount,
        trackingCode: trackingFor(rate.carrier),
        trackingStatus: status,
        trackingAt: new Date(shipped.getTime() + Math.min(age, rate.days) * 86_400_000 + 3_600_000 * 5),
        estDelivery: addDays(day, rate.days),
        weightOz,
        lengthIn: 16,
        widthIn: 12,
        heightIn: 10,
        notifyCustomer: true,
        notifiedAt: shipped,
        boughtBy: u.office.id,
        createdAt: new Date(shipped.getTime() - 3_600_000),
        updatedAt: shipped,
      })
      .returning();
    await db.update(shipments).set({ carrier: `${rate.carrier} ${rate.service}`, tracking: label.trackingCode, weight: round4(weightOz / 16) }).where(eq(shipments.id, s.id));
    await postEvent(db, { orgId: northline.id, event: "shipping.label", amount: rate.amount, date: day, memo: `${rate.carrier} ${rate.service} label for ${s.number}`, sourceType: "label", sourceId: label.id });
  }

  // Customers of the factory, the wholesaler and the contractor can sign in to see their orders and invoices.
  for (const name of ["Northline Kitting & Assembly", "Tidewater Restaurant Supply", "Brightline Electric"]) {
    const o = await orgByName(db, name);
    await db
      .update(orgs)
      .set({ settings: { ...o.settings, portal: { enabled: true } } })
      .where(eq(orgs.id, o.id));
  }

  // The wholesaler's order page: the everyday lines a restaurant reorders, and what it has taken.
  const tidewater = await orgByName(db, "Tidewater Restaurant Supply");
  const offered = await db
    .select({ id: items.id, sku: items.sku, price: items.salesPrice })
    .from(items)
    .where(and(eq(items.orgId, tidewater.id), eq(items.type, "buy"), sql`${items.salesPrice} > 0`))
    .orderBy(items.sku)
    .limit(14);
  await db
    .update(items)
    .set({ soldOnline: true })
    .where(inArray(items.id, offered.map((i) => i.id)));
  await db
    .update(orgs)
    .set({
      settings: {
        ...tidewater.settings,
        portal: { enabled: true },
        orderPage: { enabled: true, key: "tidewater-supply", showStock: true, intro: "Order by 2pm for next-day delivery on our own trucks in Savannah and the Lowcountry. We confirm every order by email." },
      },
    })
    .where(eq(orgs.id, tidewater.id));
  const actor = { orgId: tidewater.id, userId: u.owner.id };
  const pickItem = () => offered[Math.floor(rnd() * offered.length)];
  const web = [
    { company: "Marsh Hen Oyster Bar", name: "Dana Whitlock", email: "dana@marshhenoysters.example.com", phone: "(912) 555-0188", address: { line1: "12 River St", city: "Savannah", state: "GA", postalCode: "31401", country: "US" }, po: null, days: -1 },
    { company: "Tybee Taco Shack", name: "Luis Ortega", email: "luis@tybeetaco.example.com", phone: "(912) 555-0133", address: { line1: "1610 Butler Ave", city: "Tybee Island", state: "GA", postalCode: "31328", country: "US" }, po: "TTS-218", days: 0 },
  ];
  for (const [i, w] of web.entries()) {
    const { customer } = await findOrCreateWebCustomer(db, actor, w);
    const lines = [pickItem(), pickItem()].filter((x, j, all) => all.findIndex((y) => y.id === x.id) === j).map((it) => ({ itemId: it.id, qty: 1 + Math.floor(rnd() * 4), unitPrice: Number(it.price) }));
    await createOrder(db, actor, {
      customerId: customer.id,
      customerPo: w.po,
      orderDate: addDays(today(), w.days),
      shipTo: w.address,
      internalNotes: `Placed on the order page by ${w.name}, ${w.phone}.`,
      lines,
      source: "web",
      externalRef: `web:sample-${i + 1}`,
    });
  }
  const shop = await findOrCreateWebCustomer(db, actor, { company: "Starland Coffee Cart", name: "Mae Jordan", email: "mae@starlandcart.example.com", address: { line1: "2400 Bull St", city: "Savannah", state: "GA", postalCode: "31401", country: "US" } });
  const cups = offered.find((i) => /CUP|LID/.test(i.sku)) ?? offered[0];
  await createOrder(db, actor, {
    customerId: shop.customer.id,
    customerPo: "#1042",
    orderDate: today(),
    shipTo: { line1: "2400 Bull St", city: "Savannah", state: "GA", postalCode: "31401", country: "US" },
    freight: 12.5,
    internalNotes: "From Shopify #1042, paid there.",
    lines: [{ itemId: cups.id, qty: 2, unitPrice: Number(cups.price) }],
    source: "shopify",
    externalRef: "5550041042",
  });
}
