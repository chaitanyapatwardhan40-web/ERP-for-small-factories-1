/**
 * The seams in the sample companies: labels on the factory's recent parcels
 * with tracking as far as each has got, the customer portal switched on, the
 * job shop's order page with its own products and the orders it took, one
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
import type { DemoUsers } from "./seed";
import { JOB_SHOP } from "./seed-jobshop";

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
  const samples = await db.select({ id: orgs.id }).from(orgs).where(inArray(orgs.name, ["Northline Kitting & Assembly", JOB_SHOP]));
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

  // Customers of both shops can sign in to see their orders and invoices.
  for (const name of ["Northline Kitting & Assembly", JOB_SHOP]) {
    const o = await orgByName(db, name);
    await db
      .update(orgs)
      .set({ settings: { ...o.settings, portal: { enabled: true } } })
      .where(eq(orgs.id, o.id));
  }

  // The job shop's order page: the things it makes for other machine shops, from stock, and what it has taken.
  const shop = await orgByName(db, JOB_SHOP);
  const offered = await db
    .select({ id: items.id, sku: items.sku, price: items.salesPrice })
    .from(items)
    .where(and(eq(items.orgId, shop.id), eq(items.soldOnline, true), sql`${items.salesPrice} > 0`))
    .orderBy(items.sku);
  await db
    .update(orgs)
    .set({
      settings: {
        ...shop.settings,
        portal: { enabled: true },
        orderPage: { enabled: true, key: "millbrook-machine", showStock: true, intro: "Soft jaws, fixture plates and T-slot nuts, made here and shipped the next working day. For parts to your drawing, send the drawing to quotes@millbrookmachine.example.com." },
      },
    })
    .where(eq(orgs.id, shop.id));
  const actor = { orgId: shop.id, userId: u.owner.id };
  const pickItem = () => offered[Math.floor(rnd() * offered.length)];
  const web = [
    { company: "Precision Tool & Die", name: "Gary Voss", email: "gary@precisiontooldie.example.com", phone: "(616) 555-0188", address: { line1: "4410 Clay Ave SW", city: "Wyoming", state: "MI", postalCode: "49548", country: "US" }, po: null, days: -1 },
    { company: "Harbor Prototype Works", name: "Nina Patel", email: "nina@harborprototype.example.com", phone: "(616) 555-0133", address: { line1: "16 Washington Ave", city: "Grand Haven", state: "MI", postalCode: "49417", country: "US" }, po: "HPW-218", days: 0 },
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
  const garage = await findOrCreateWebCustomer(db, actor, { company: "Ridgeview Garage CNC", name: "Owen Marsh", email: "owen@ridgeviewcnc.example.com", address: { line1: "812 Lake Dr SE", city: "Grand Rapids", state: "MI", postalCode: "49506", country: "US" } });
  const jaws = offered.find((i) => i.sku.startsWith("SJ-")) ?? offered[0];
  await createOrder(db, actor, {
    customerId: garage.customer.id,
    customerPo: "#1042",
    orderDate: today(),
    shipTo: { line1: "812 Lake Dr SE", city: "Grand Rapids", state: "MI", postalCode: "49506", country: "US" },
    freight: 12.5,
    internalNotes: "From Shopify #1042, paid there.",
    lines: [{ itemId: jaws.id, qty: 2, unitPrice: Number(jaws.price) }],
    source: "shopify",
    externalRef: "5550041042",
  });
}
