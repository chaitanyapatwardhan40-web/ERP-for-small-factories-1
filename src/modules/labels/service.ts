import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { contacts, customers, items, orgs, salesOrders, shipmentLabels, shipmentLines, shipments, type Address } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { isDemo, appUrl } from "@/lib/env";
import { fmtDate, fmtQty, round4, today } from "@/lib/money";
import { postEvent, reverseSource } from "@/modules/books/service";
import { assertMayConnect, getIntegration, newHookKey, removeIntegration, saveIntegration } from "@/modules/integrations/service";
import { randomToken } from "@/lib/secrets";
import { usableAddress } from "@/lib/forms";
import { sendMessage, documentLink } from "@/modules/messages/service";
import { resendSender, type Sender } from "@/modules/messages/provider";
import { countryCode, easypost, EasyPostError, labelFile, type EpAddress, type EpShipment } from "./easypost";
import { sampleRates, sampleTrackingCode } from "./sample";

type Actor = { orgId: string; userId: string };
type Fetch = typeof fetch;

export class LabelError extends Error {}

export type Parcel = { weightLb: number; length: number; width: number; height: number };
export type LabelRate = { id: string; carrier: string; service: string; amount: number; currency: string; days: number | null };
export type LabelMode = "easypost" | "sample" | "off";

/** Where labels come from for this company: its EasyPost account, made-up samples (sample companies, the demo), or nowhere yet. */
export async function labelMode(db: DbOrTx, orgId: string): Promise<LabelMode> {
  const conn = await getIntegration<{ hookKey?: string }>(db, orgId, "easypost");
  if (conn?.secrets?.apiKey) return "easypost";
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  return org?.settings.demoBuiltOn || isDemo() ? "sample" : "off";
}

export function serviceLabel(carrier: string, service: string) {
  const words = service
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  const stripped = words.toLowerCase().startsWith(carrier.toLowerCase() + " ") ? words.slice(carrier.length + 1) : words;
  return stripped
    .split(" ")
    .map((w) => (/^[A-Z0-9]+$/.test(w) && w.length <= 3 ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

function epAddress(a: Address | null | undefined, who: { name?: string | null; company?: string | null; phone?: string | null; email?: string | null }): EpAddress {
  return {
    name: who.name ?? undefined,
    company: who.company ?? undefined,
    street1: a?.line1?.trim() ?? "",
    street2: a?.line2?.trim() || undefined,
    city: a?.city?.trim() ?? "",
    state: a?.state?.trim() ?? "",
    zip: a?.postalCode?.trim() ?? "",
    country: countryCode(a?.country),
    phone: who.phone ?? undefined,
    email: who.email ?? undefined,
  };
}

/** Everything the label card needs: the two addresses, a parcel to start from, the live label and the ones before it. */
export async function labelSetup(db: DbOrTx, orgId: string, shipmentId: string) {
  const [row] = await db
    .select({ s: shipments, c: customers, o: salesOrders })
    .from(shipments)
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .innerJoin(salesOrders, eq(salesOrders.id, shipments.orderId))
    .where(and(eq(shipments.id, shipmentId), eq(shipments.orgId, orgId)));
  if (!row) throw new LabelError("Shipment not found");
  const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
  const company = org?.settings.company;
  const [contact] = await db
    .select({ name: contacts.name, email: contacts.email, phone: contacts.phone })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.partyType, "customer"), eq(contacts.partyId, row.c.id)))
    .orderBy(desc(contacts.primary))
    .limit(1);
  const lines = await db
    .select({ qty: shipmentLines.qty, weight: items.weight })
    .from(shipmentLines)
    .innerJoin(items, eq(items.id, shipmentLines.itemId))
    .where(eq(shipmentLines.shipmentId, shipmentId));
  const itemsWeight = round4(lines.reduce((s, l) => s + Number(l.qty) * Number(l.weight), 0));
  const box = org?.settings.labels?.box ?? { length: 12, width: 10, height: 8 };
  const labels = await db.select().from(shipmentLabels).where(eq(shipmentLabels.shipmentId, shipmentId)).orderBy(desc(shipmentLabels.createdAt));
  const toAddress = usableAddress(row.s.shipTo) ?? usableAddress(row.c.shippingAddress) ?? usableAddress(row.c.billingAddress);
  return {
    shipment: row.s,
    customer: row.c,
    order: row.o,
    from: epAddress(company?.address, { company: company?.legalName || org?.name, phone: company?.phone, email: company?.email }),
    to: epAddress(toAddress, { name: contact?.name, company: row.c.name, phone: contact?.phone ?? row.c.phone, email: contact?.email ?? row.c.email }),
    notifyTo: contact?.email ?? row.c.email ?? null,
    parcel: { weightLb: Number(row.s.weight) > 0 ? Number(row.s.weight) : Math.max(0.5, Math.ceil(itemsWeight * 10) / 10), ...box } as Parcel,
    live: labels.find((l) => l.status === "bought" || l.status === "voiding") ?? null,
    history: labels.filter((l) => l.status !== "bought" && l.status !== "voiding"),
    chargeCustomer: org?.settings.labels?.chargeCustomer ?? false,
  };
}

function checkAddresses(from: EpAddress, to: EpAddress) {
  if (!from.street1 || !from.city || !from.zip) throw new LabelError("Add your company's address in Settings → Company first: it goes on every label as the return address.");
  if (!to.street1 || !to.city || !to.zip) throw new LabelError("This shipment has no ship-to address. Add one on the order or the customer.");
  if (from.country !== to.country)
    throw new LabelError("A label across a border needs a customs form, which Kitwise does not fill in yet. Buy this one on EasyPost's site and type the tracking number in below.");
}

function checkParcel(p: Parcel) {
  if (!(p.weightLb > 0)) throw new LabelError("Give the package's weight.");
  if (p.weightLb > 150) throw new LabelError("Over 150 lb is freight, not a parcel. Book it with the carrier.");
  if ([p.length, p.width, p.height].some((d) => !(d >= 0) || d > 108)) throw new LabelError("Give the box's size in inches (up to 108).");
}

async function easypostFor(db: DbOrTx, orgId: string, fetchFn?: Fetch) {
  const conn = await getIntegration(db, orgId, "easypost");
  const key = conn?.secrets?.apiKey;
  if (!key) throw new LabelError(conn?.hasSecrets ? "The saved EasyPost key can no longer be read. Enter it again in Settings → Connections." : "Connect EasyPost in Settings → Connections to buy labels.");
  return easypost(key, fetchFn);
}

function ratesFrom(s: EpShipment): LabelRate[] {
  return (s.rates ?? [])
    .map((r) => ({ id: r.id, carrier: r.carrier, service: serviceLabel(r.carrier, r.service), amount: Number(r.rate), currency: r.currency ?? "USD", days: r.delivery_days ?? r.est_delivery_days ?? null }))
    .filter((r) => Number.isFinite(r.amount))
    .sort((a, b) => a.amount - b.amount);
}

/** Ask for prices: EasyPost rates the parcel between the two addresses; a sample company gets made-up ones. */
export async function quoteLabel(db: DbOrTx, actor: Actor, shipmentId: string, parcel: Parcel, fetchFn?: Fetch): Promise<{ mode: LabelMode; providerShipmentId: string | null; rates: LabelRate[]; note?: string }> {
  checkParcel(parcel);
  const setup = await labelSetup(db, actor.orgId, shipmentId);
  if (setup.live) throw new LabelError("This shipment already has a label. Void it first to buy another.");
  checkAddresses(setup.from, setup.to);
  const mode = await labelMode(db, actor.orgId);
  if (mode === "off") throw new LabelError("Connect EasyPost in Settings → Connections to buy labels.");
  const weightOz = round4(parcel.weightLb * 16);
  if (mode === "sample") {
    return { mode, providerShipmentId: null, rates: sampleRates(weightOz, setup.from.zip, setup.to.zip).map((r) => ({ ...r, currency: "USD" })) };
  }
  const ep = await easypostFor(db, actor.orgId, fetchFn);
  const dims = parcel.length > 0 && parcel.width > 0 && parcel.height > 0;
  try {
    const s = await ep.createShipment({
      to: setup.to,
      from: setup.from,
      parcel: { weight: weightOz, ...(dims ? { length: parcel.length, width: parcel.width, height: parcel.height } : {}) } as { length: number; width: number; height: number; weight: number },
      reference: setup.shipment.number,
    });
    const rates = ratesFrom(s);
    const note = rates.length ? undefined : (s.messages ?? []).map((m) => [m.carrier, m.message].filter(Boolean).join(": ")).join("; ") || "No carrier offered a price for this parcel.";
    return { mode, providerShipmentId: s.id, rates, note };
  } catch (e) {
    if (e instanceof EasyPostError) throw new LabelError(e.message);
    throw e;
  }
}

export type BuyInput = { shipmentId: string; providerShipmentId?: string | null; rateId: string; parcel: Parcel; chargeCustomer?: boolean; notifyCustomer?: boolean };

/** Buy the chosen rate. The label goes on the shipment with its tracking number; its cost posts to Shipping and Postage. */
export async function buyLabel(db: DbOrTx, actor: Actor, input: BuyInput, fetchFn?: Fetch) {
  checkParcel(input.parcel);
  const setup = await labelSetup(db, actor.orgId, input.shipmentId);
  if (setup.live) throw new LabelError("This shipment already has a label. Void it first to buy another.");
  checkAddresses(setup.from, setup.to);
  const mode = await labelMode(db, actor.orgId);
  if (mode === "off") throw new LabelError("Connect EasyPost in Settings → Connections to buy labels.");
  const weightOz = round4(input.parcel.weightLb * 16);

  let bought: Bought;
  if (mode === "sample") {
    const rate = sampleRates(weightOz, setup.from.zip, setup.to.zip).find((r) => r.id === input.rateId);
    if (!rate) throw new LabelError("That price is no longer offered. Ask for prices again.");
    bought = { provider: "sample", providerShipmentId: null, carrier: rate.carrier, service: rate.service, amount: rate.amount, currency: "USD", tracking: sampleTrackingCode(rate.carrier), trackingUrl: null, labelUrl: null, test: false, trackingStatus: "pre_transit" };
  } else {
    if (!input.providerShipmentId) throw new LabelError("Ask for prices first.");
    const ep = await easypostFor(db, actor.orgId, fetchFn);
    let s: EpShipment;
    try {
      s = await ep.buy(input.providerShipmentId, input.rateId);
    } catch (e) {
      if (e instanceof EasyPostError) throw new LabelError(e.message);
      throw e;
    }
    const rate = s.selected_rate;
    if (!s.tracking_code || !rate) throw new LabelError("EasyPost did not return a label. Nothing was charged on our side; check EasyPost before trying again.");
    bought = {
      provider: "easypost",
      providerShipmentId: s.id,
      carrier: rate.carrier,
      service: serviceLabel(rate.carrier, rate.service),
      amount: Number(rate.rate),
      currency: rate.currency ?? "USD",
      tracking: s.tracking_code,
      trackingUrl: s.tracker?.public_url ?? null,
      labelUrl: labelFile(s),
      test: s.mode === "test",
      trackingStatus: s.tracker?.status ?? "pre_transit",
    };
  }

  try {
    return await db.transaction((tx) => recordLabel(tx, actor, input, setup.shipment, bought, weightOz));
  } catch (e) {
    // Bought but not recorded (a locked period, say): ask for the money back rather than leave a label nobody can see.
    if (bought.provider === "easypost" && bought.providerShipmentId) await (await easypostFor(db, actor.orgId, fetchFn)).refund(bought.providerShipmentId).catch(() => null);
    throw e;
  }
}

type Bought = { provider: "easypost" | "sample"; providerShipmentId: string | null; carrier: string; service: string; amount: number; currency: string; tracking: string; trackingUrl: string | null; labelUrl: string | null; test: boolean; trackingStatus: string | null };

async function recordLabel(db: DbOrTx, actor: Actor, input: BuyInput, shipment: typeof shipments.$inferSelect, bought: Bought, weightOz: number) {
  const charge = !!input.chargeCustomer && !shipment.invoiceId;
  const [label] = await db
    .insert(shipmentLabels)
    .values({
      orgId: actor.orgId,
      shipmentId: input.shipmentId,
      provider: bought.provider,
      providerShipmentId: bought.providerShipmentId,
      carrier: bought.carrier,
      service: bought.service,
      rate: round4(bought.amount),
      currency: bought.currency,
      trackingCode: bought.tracking,
      trackingUrl: bought.trackingUrl,
      labelUrl: bought.labelUrl,
      trackingStatus: bought.trackingStatus,
      trackingAt: new Date(),
      weightOz,
      lengthIn: input.parcel.length,
      widthIn: input.parcel.width,
      heightIn: input.parcel.height,
      test: bought.test,
      chargedToCustomer: charge,
      notifyCustomer: input.notifyCustomer ?? true,
      boughtBy: actor.userId,
    })
    .returning();
  await db
    .update(shipments)
    .set({
      carrier: `${bought.carrier} ${bought.service}`,
      tracking: bought.tracking,
      weight: input.parcel.weightLb,
      ...(charge ? { freightCharge: round4(Number(shipment.freightCharge) + bought.amount) } : {}),
      updatedAt: new Date(),
    })
    .where(eq(shipments.id, input.shipmentId));
  // A test label costs nothing, so it posts nothing.
  if (!bought.test)
    await postEvent(db, { orgId: actor.orgId, event: "shipping.label", amount: bought.amount, date: today(), memo: `${bought.carrier} ${bought.service} label for ${shipment.number}`, sourceType: "label", sourceId: label.id });
  await audit(db, { ...actor, action: "label.buy", entityType: "shipment", entityId: input.shipmentId, data: { carrier: bought.carrier, service: bought.service, rate: bought.amount, tracking: bought.tracking, provider: bought.provider, test: bought.test } });
  return label;
}

/** Void a label that was not used: EasyPost asks the carrier for the money back; the cost comes off the books and off the customer's freight. */
/** Once the carrier has scanned the package the label is used: no refund. */
export function scanned(label: { trackingStatus: string | null }) {
  return !!label.trackingStatus && !["pre_transit", "unknown"].includes(label.trackingStatus);
}

export async function voidLabel(db: DbOrTx, actor: Actor, labelId: string, fetchFn?: Fetch) {
  const [label] = await db
    .select()
    .from(shipmentLabels)
    .where(and(eq(shipmentLabels.id, labelId), eq(shipmentLabels.orgId, actor.orgId)));
  if (!label) throw new LabelError("Label not found");
  if (label.status !== "bought") throw new LabelError("This label is already voided.");
  if (scanned(label)) throw new LabelError("The carrier has scanned this package, so the label cannot be voided.");
  let status: "voided" | "voiding" | "void_refused" = "voided";
  if (label.provider === "easypost" && label.providerShipmentId) {
    const ep = await easypostFor(db, actor.orgId, fetchFn);
    try {
      const s = await ep.refund(label.providerShipmentId);
      status = s.refund_status === "rejected" ? "void_refused" : s.refund_status === "refunded" ? "voided" : "voiding";
    } catch (e) {
      if (e instanceof EasyPostError) throw new LabelError(e.message);
      throw e;
    }
  }
  if (status === "void_refused") {
    // Recorded before the error goes back, so the card stops offering a void that cannot work.
    await db.update(shipmentLabels).set({ status, updatedAt: new Date() }).where(eq(shipmentLabels.id, label.id));
    await audit(db, { ...actor, action: "label.void_refused", entityType: "shipment", entityId: label.shipmentId, data: { tracking: label.trackingCode } });
    throw new LabelError(`${label.carrier} refused to refund this label, so its cost stays in the books.`);
  }
  // The refund was asked for outside any transaction; what it means for our records is one.
  await db.transaction(async (tx) => {
    await tx.update(shipmentLabels).set({ status: "voided", voidedAt: new Date(), updatedAt: new Date() }).where(eq(shipmentLabels.id, label.id));
    if (!label.test) await reverseSource(tx, actor, "label", label.id, `Label ${label.trackingCode} voided`, today());
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, label.shipmentId));
    if (s) {
      const stillCharged = label.chargedToCustomer && !s.invoiceId;
      await tx
        .update(shipments)
        .set({
          ...(s.tracking === label.trackingCode ? { tracking: null, carrier: null } : {}),
          ...(stillCharged ? { freightCharge: Math.max(0, round4(Number(s.freightCharge) - Number(label.rate))) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(shipments.id, s.id));
    }
    await audit(tx, { ...actor, action: "label.void", entityType: "shipment", entityId: label.shipmentId, data: { tracking: label.trackingCode, refund: status } });
  });
  return { status: status === "voiding" ? "requested" : "voided" };
}

export type TrackerUpdate = { tracking_code?: string | null; status?: string | null; est_delivery_date?: string | null; public_url?: string | null; updated_at?: string | null };

/** A tracking update from EasyPost: the label's status moves on. Returns the shipment it belongs to, if any. */
export async function applyTracking(db: DbOrTx, orgId: string, tracker: TrackerUpdate) {
  if (!tracker.tracking_code) return null;
  const rows = await db
    .select()
    .from(shipmentLabels)
    .where(and(eq(shipmentLabels.orgId, orgId), eq(shipmentLabels.trackingCode, tracker.tracking_code), ne(shipmentLabels.status, "voided")));
  if (!rows.length) return null;
  const at = tracker.updated_at ? new Date(tracker.updated_at) : new Date();
  await db
    .update(shipmentLabels)
    .set({
      trackingStatus: tracker.status ?? null,
      trackingAt: Number.isNaN(at.getTime()) ? new Date() : at,
      estDelivery: tracker.est_delivery_date ? tracker.est_delivery_date.slice(0, 10) : null,
      ...(tracker.public_url ? { trackingUrl: tracker.public_url } : {}),
      updatedAt: new Date(),
    })
    .where(inArray(shipmentLabels.id, rows.map((r) => r.id)));
  return rows[0].shipmentId;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * Tell the customer their order has gone, with the tracking number. Sent once
 * per label, when the shipment is shipped and the label asks for it. Without
 * an email provider the message is kept as unsent, like every other.
 */
export async function notifyShipped(db: DbOrTx, actor: Actor, shipmentId: string, sender: Sender | null = resendSender()) {
  const setup = await labelSetup(db, actor.orgId, shipmentId);
  const label = setup.live;
  if (!label || setup.shipment.status !== "shipped" || !label.notifyCustomer || label.notifiedAt || !setup.notifyTo) return null;
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, actor.orgId));
  const company = org?.name ?? "";
  const lines = await db
    .select({ sku: items.sku, name: items.name, qty: shipmentLines.qty })
    .from(shipmentLines)
    .innerJoin(items, eq(items.id, shipmentLines.itemId))
    .where(eq(shipmentLines.shipmentId, shipmentId));
  const orderRef = `${setup.order.number}${setup.order.customerPo ? ` (your PO ${setup.order.customerPo})` : ""}`;
  const when = setup.shipment.shippedAt ? fmtDate(setup.shipment.shippedAt) : fmtDate(today());
  const opening = `Order ${orderRef} left us on ${when} by ${label.carrier} ${label.service}. The tracking number is ${label.trackingCode}.`;
  const track = label.trackingUrl ? `<p style="margin:16px 0"><a href="${esc(label.trackingUrl)}" style="background:#0f7b6c;color:#fff;padding:10px 16px;border-radius:4px;text-decoration:none">Track the package</a></p>` : "";
  const orderLink = documentLink(actor.orgId, "order", setup.order.id);
  const portal = org?.settings.portal?.enabled ? `<p>Your orders, invoices and tracking are always in <a href="${esc(`${appUrl()}/portal`)}">our customer portal</a>.</p>` : "";
  const rows = lines.map((l) => `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${esc(l.sku)} ${esc(l.name)}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${fmtQty(l.qty)}</td></tr>`).join("");
  const html = `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23;max-width:640px">
<p>${esc(opening)}</p>${track}
<table style="border-collapse:collapse;width:100%;margin:12px 0"><thead><tr><th style="text-align:left;padding:4px 8px;border-bottom:2px solid #1b1f23">In the box</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #1b1f23">Qty</th></tr></thead><tbody>${rows}</tbody></table>
<p><a href="${esc(orderLink)}">View order ${esc(setup.order.number)}</a></p>${portal}
<p>${esc(company)}</p></div>`;
  const text = `${opening}\n${label.trackingUrl ? `Track it: ${label.trackingUrl}\n` : ""}\n${lines.map((l) => `${l.sku} ${l.name}  ${fmtQty(l.qty)}`).join("\n")}\n\nView the order: ${orderLink}\n\n${company}`;
  const msg = await sendMessage(db, actor, { kind: "shipment", entityType: "shipment", entityId: shipmentId, to: setup.notifyTo, subject: `Order ${setup.order.number} has shipped`, html, text }, sender);
  await db.update(shipmentLabels).set({ notifiedAt: new Date(), updatedAt: new Date() }).where(eq(shipmentLabels.id, label.id));
  return { to: setup.notifyTo, sent: msg.sent };
}

/**
 * Connect the company's EasyPost account: check the key, then ask EasyPost to
 * call us with tracking updates at an address only it knows, signed with a
 * secret only it and we know. Without a public https address (a laptop) the
 * key still works for labels; tracking then stays at "label made".
 */
export async function connectEasypost(db: DbOrTx, actor: Actor, apiKey: string, fetchFn?: Fetch) {
  await assertMayConnect(db, actor.orgId);
  const key = apiKey.trim();
  if (key.length < 10) throw new LabelError("Paste the whole API key from EasyPost (Account → API Keys).");
  const ep = easypost(key, fetchFn);
  try {
    await ep.check();
  } catch (e) {
    if (e instanceof EasyPostError) throw new LabelError(e.message);
    throw e;
  }
  const previous = await getIntegration<{ webhookId?: string }>(db, actor.orgId, "easypost");
  if (previous?.config.webhookId && previous.secrets?.apiKey) await easypost(previous.secrets.apiKey, fetchFn).deleteWebhook(previous.config.webhookId).catch(() => null);
  const hookKey = newHookKey();
  const webhookSecret = randomToken(24);
  const base = appUrl();
  let webhookId: string | null = null;
  let webhookNote: string | null = null;
  if (base.startsWith("https://")) {
    try {
      webhookId = (await ep.createWebhook(`${base}/api/webhooks/easypost/${hookKey}`, webhookSecret)).id;
    } catch (e) {
      webhookNote = `Tracking updates are off: ${e instanceof Error ? e.message : "EasyPost refused the address"}.`;
    }
  } else webhookNote = "Tracking updates need the app on a public https address.";
  return saveIntegration(db, actor, "easypost", { hookKey, webhookId, webhookNote, keyEnd: key.slice(-4) }, { apiKey: key, webhookSecret });
}

export async function disconnectEasypost(db: DbOrTx, actor: Actor, fetchFn?: Fetch) {
  const conn = await getIntegration<{ webhookId?: string }>(db, actor.orgId, "easypost");
  if (conn?.config.webhookId && conn.secrets?.apiKey) await easypost(conn.secrets.apiKey, fetchFn).deleteWebhook(conn.config.webhookId).catch(() => null);
  await removeIntegration(db, actor, "easypost");
}
