import { createHmac } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { inboundEvents, integrations, items, salesOrders, shopLinks, type Address } from "@/lib/db/schema";
import { appUrl } from "@/lib/env";
import { round4, today } from "@/lib/money";
import { sameText, sealJson } from "@/lib/secrets";
import { audit } from "@/lib/audit";
import { assertMayConnect, getIntegration, markIntegration, newHookKey, ownerOf, patchIntegrationConfig, removeIntegration, saveIntegration } from "@/modules/integrations/service";
import { createOrder, type OrderLineInput } from "@/modules/sales/service";
import { availableToSell, findOrCreateWebCustomer } from "./service";

/**
 * Shopify: orders come in on their own and stock levels go back. The shop's
 * owner makes an app in Shopify's Dev Dashboard (scopes read_orders,
 * read_products, read_inventory, write_inventory, read_locations), installs
 * it on the store and gives us its client ID and secret; we trade those for
 * an access token (the client credentials grant, good for 24 hours). An app
 * made in the Shopify admin before 2026 shows an Admin API access token
 * instead, which works as it is. The client secret also signs Shopify's
 * webhook calls. SHOPIFY_API_BASE points the calls elsewhere (tests).
 */
export const SHOPIFY_API_VERSION = "2026-10";
export const SHOPIFY_SCOPES = ["read_orders", "read_products", "read_inventory", "write_inventory", "read_locations"];

export class ShopifyError extends Error {}

type Fetch = typeof fetch;
type Actor = { orgId: string; userId: string };
export type ShopifyConfig = {
  shop?: string;
  shopName?: string;
  clientId?: string;
  hookKey?: string;
  webhookId?: string | null;
  webhookNote?: string | null;
  locations?: { id: string; name: string }[];
  locationId?: string;
  lastSyncAt?: string;
  lastSyncNote?: string;
};

/** "mystore", "mystore.myshopify.com" or the admin address, as the store's permanent domain. */
export function shopDomain(input: string) {
  const s = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  const domain = s.includes(".") ? s : `${s}.myshopify.com`;
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw new ShopifyError("Give the store's myshopify.com address, for example yourstore.myshopify.com.");
  return domain;
}

const origin = (shop: string) => (process.env.SHOPIFY_API_BASE ? process.env.SHOPIFY_API_BASE.replace(/\/$/, "") : `https://${shop}`);

const tokens = new Map<string, { token: string; expires: number }>();

async function requestToken(shop: string, clientId: string, clientSecret: string, fetchFn: Fetch) {
  let res: Response;
  try {
    res = await fetchFn(`${origin(shop)}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new ShopifyError(`Shopify could not be reached (${e instanceof Error ? e.message : "network"}).`);
  }
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string; errors?: string };
  if (!res.ok || !body.access_token) {
    const why = body.error_description ?? body.error ?? body.errors ?? `answered ${res.status}`;
    if (/shop_not_permitted/.test(String(body.error ?? "") + String(why)))
      throw new ShopifyError("Shopify will not give a token for this store to this app: make the app in the store owner's own Dev Dashboard and install it on the store.");
    throw new ShopifyError(`Shopify did not accept the client ID and secret (${why}).`);
  }
  return { token: body.access_token, expires: Date.now() + (body.expires_in ?? 86_399) * 1000 };
}

/** An access token: the legacy one as it is, else a cached one, else a fresh one from the client credentials. */
async function accessToken(db: DbOrTx, orgId: string, fetchFn: Fetch, fresh = false) {
  const conn = await getIntegration<ShopifyConfig>(db, orgId, "shopify");
  if (!conn?.config.shop) throw new ShopifyError("Shopify is not connected.");
  const s = conn.secrets;
  if (!s) throw new ShopifyError("The saved Shopify keys can no longer be read. Connect the store again in Settings → Connections.");
  if (s.accessToken) return { shop: conn.config.shop, token: s.accessToken };
  const cached = tokens.get(orgId);
  if (!fresh && cached && cached.expires > Date.now() + 300_000) return { shop: conn.config.shop, token: cached.token };
  if (!fresh && s.token && Number(s.tokenExpires) > Date.now() + 300_000) {
    tokens.set(orgId, { token: s.token, expires: Number(s.tokenExpires) });
    return { shop: conn.config.shop, token: s.token };
  }
  if (!conn.config.clientId || !s.clientSecret) throw new ShopifyError("Shopify needs the app's client ID and secret.");
  const t = await requestToken(conn.config.shop, conn.config.clientId, s.clientSecret, fetchFn);
  tokens.set(orgId, t);
  // Kept sealed so the next server does not ask again; no audit line, it is housekeeping.
  await db
    .update(integrations)
    .set({ secretSealed: sealJson({ ...s, token: t.token, tokenExpires: String(t.expires) }), updatedAt: new Date() })
    .where(and(eq(integrations.orgId, orgId), eq(integrations.kind, "shopify")));
  return { shop: conn.config.shop, token: t.token };
}

type GqlResult<T> = { data?: T; errors?: { message: string }[] | string };

export async function shopifyGraphql<T>(db: DbOrTx, orgId: string, query: string, variables: Record<string, unknown> = {}, fetchFn: Fetch = fetch): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { shop, token } = await accessToken(db, orgId, fetchFn, attempt > 0);
    let res: Response;
    try {
      res = await fetchFn(`${origin(shop)}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new ShopifyError(`Shopify could not be reached (${e instanceof Error ? e.message : "network"}).`);
    }
    if (res.status === 401 && attempt === 0) {
      tokens.delete(orgId);
      continue;
    }
    const body = (await res.json().catch(() => ({}))) as GqlResult<T>;
    if (!res.ok || body.errors) {
      const why = Array.isArray(body.errors) ? body.errors.map((e) => e.message).join("; ") : (body.errors ?? `answered ${res.status}`);
      throw new ShopifyError(`Shopify: ${why}`);
    }
    return body.data as T;
  }
  throw new ShopifyError("Shopify did not accept the access token.");
}

/** Shopify signs each webhook call: X-Shopify-Hmac-Sha256 is the base64 HMAC-SHA256 of the raw body with the app's client secret. */
export function shopifySignature(body: string, secret: string) {
  return createHmac("sha256", secret).update(body, "utf8").digest("base64");
}

export function verifyShopifySignature(header: string | null, body: string, secret: string | undefined | null) {
  if (!header || !secret) return false;
  return sameText(header, shopifySignature(body, secret));
}

const SHOP_QUERY = `query KitwiseShop { shop { name currencyCode } locations(first: 50) { nodes { id name isActive } } }`;
const WEBHOOK_CREATE = `mutation KitwiseWebhook($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { webhookSubscription { id } userErrors { field message } }
}`;
const WEBHOOK_DELETE = `mutation KitwiseWebhookDelete($id: ID!) { webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId userErrors { message } } }`;

/**
 * Connect a store: trade the credentials for a token, read the store's name
 * and locations, and ask Shopify to send new orders to an address only it
 * knows. Then match products by SKU so stock can go back.
 */
export async function connectShopify(db: DbOrTx, actor: Actor, input: { shop: string; clientId?: string; clientSecret: string; accessToken?: string }, fetchFn: Fetch = fetch) {
  await assertMayConnect(db, actor.orgId);
  const shop = shopDomain(input.shop);
  if (!input.clientSecret.trim()) throw new ShopifyError("Give the app's client secret: it also signs the orders Shopify sends.");
  if (!input.accessToken?.trim() && !input.clientId?.trim()) throw new ShopifyError("Give the app's client ID (or, for an app made in the admin before 2026, its Admin API access token).");
  const previous = await getIntegration<ShopifyConfig>(db, actor.orgId, "shopify");
  const hookKey = previous?.config.hookKey ?? newHookKey();
  tokens.delete(actor.orgId);
  await saveIntegration(db, actor, "shopify", { shop, clientId: input.clientId?.trim() || null, hookKey }, { clientSecret: input.clientSecret.trim(), accessToken: input.accessToken?.trim() || "", token: "", tokenExpires: "" });
  try {
    const info = await shopifyGraphql<{ shop: { name: string; currencyCode: string }; locations: { nodes: { id: string; name: string; isActive: boolean }[] } }>(db, actor.orgId, SHOP_QUERY, {}, fetchFn);
    const locations = info.locations.nodes.filter((l) => l.isActive).map((l) => ({ id: l.id, name: l.name }));
    let webhookId: string | null = previous?.config.webhookId ?? null;
    let webhookNote: string | null = null;
    const base = appUrl();
    if (base.startsWith("https://") || process.env.SHOPIFY_API_BASE) {
      if (webhookId) await shopifyGraphql(db, actor.orgId, WEBHOOK_DELETE, { id: webhookId }, fetchFn).catch(() => null);
      const r = await shopifyGraphql<{ webhookSubscriptionCreate: { webhookSubscription: { id: string } | null; userErrors: { message: string }[] } }>(
        db,
        actor.orgId,
        WEBHOOK_CREATE,
        { topic: "ORDERS_CREATE", sub: { uri: `${base}/api/webhooks/shopify/${hookKey}`, format: "JSON" } },
        fetchFn,
      );
      webhookId = r.webhookSubscriptionCreate.webhookSubscription?.id ?? null;
      if (!webhookId) webhookNote = `New orders will not arrive on their own: ${r.webhookSubscriptionCreate.userErrors.map((e) => e.message).join("; ") || "Shopify refused the address"}.`;
    } else webhookNote = "New orders arrive on their own once the app runs on a public https address.";
    await patchIntegrationConfig(db, actor.orgId, "shopify", {
      shopName: info.shop.name,
      locations,
      locationId: previous?.config.locationId && locations.some((l) => l.id === previous.config.locationId) ? previous.config.locationId : locations[0]?.id,
      webhookId,
      webhookNote,
    });
  } catch (e) {
    await removeIntegration(db, actor, "shopify");
    throw e instanceof ShopifyError ? e : new ShopifyError(e instanceof Error ? e.message : "Shopify could not be connected.");
  }
  const matched = await matchShopifyProducts(db, actor, fetchFn);
  return { ...matched, conn: await getIntegration<ShopifyConfig>(db, actor.orgId, "shopify") };
}

export async function disconnectShopify(db: DbOrTx, actor: Actor, fetchFn: Fetch = fetch) {
  const conn = await getIntegration<ShopifyConfig>(db, actor.orgId, "shopify");
  if (conn?.config.webhookId) await shopifyGraphql(db, actor.orgId, WEBHOOK_DELETE, { id: conn.config.webhookId }, fetchFn).catch(() => null);
  tokens.delete(actor.orgId);
  await db.delete(shopLinks).where(eq(shopLinks.orgId, actor.orgId));
  await removeIntegration(db, actor, "shopify");
}

const VARIANTS = `query KitwiseVariants($q: String!) { productVariants(first: 250, query: $q) { nodes { id sku inventoryItem { id } product { title } } } }`;

/** Find each of our products in the store by SKU, so stock can go back to the right listing. */
export async function matchShopifyProducts(db: DbOrTx, actor: Actor, fetchFn: Fetch = fetch) {
  const ours = await db
    .select({ id: items.id, sku: items.sku })
    .from(items)
    .where(and(eq(items.orgId, actor.orgId), eq(items.status, "active")));
  const bySku = new Map(ours.map((i) => [i.sku.trim().toLowerCase(), i.id]));
  let matched = 0;
  for (let i = 0; i < ours.length; i += 40) {
    const chunk = ours.slice(i, i + 40);
    const q = chunk.map((it) => `sku:"${it.sku.replace(/["\\]/g, "")}"`).join(" OR ");
    const r = await shopifyGraphql<{ productVariants: { nodes: { id: string; sku: string | null; inventoryItem: { id: string } | null }[] } }>(db, actor.orgId, VARIANTS, { q }, fetchFn);
    for (const v of r.productVariants.nodes) {
      const itemId = v.sku ? bySku.get(v.sku.trim().toLowerCase()) : undefined;
      if (!itemId || !v.inventoryItem) continue;
      await db
        .insert(shopLinks)
        .values({ orgId: actor.orgId, itemId, provider: "shopify", variantId: v.id, inventoryItemId: v.inventoryItem.id, sku: v.sku! })
        .onConflictDoUpdate({ target: [shopLinks.orgId, shopLinks.provider, shopLinks.itemId], set: { variantId: v.id, inventoryItemId: v.inventoryItem.id, sku: v.sku!, updatedAt: new Date() } });
      matched++;
    }
  }
  const linked = await db.select({ id: shopLinks.id }).from(shopLinks).where(eq(shopLinks.orgId, actor.orgId));
  return { matched: linked.length, checked: ours.length, found: matched };
}

const LEVELS = `query KitwiseLevels($ids: [ID!]!, $loc: ID!) { nodes(ids: $ids) { ... on InventoryItem { id inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { name quantity } } } } }`;
const SET = `mutation KitwiseSet($input: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message code } } }`;

/**
 * Send what we can promise to the store: on the shelf less what open orders
 * need, for every matched product at the chosen Shopify location. Each level
 * is set against the quantity Shopify had a moment before, so a sale that
 * lands in between is not written over; that one is tried again next time.
 */
export async function syncShopifyStock(db: DbOrTx, orgId: string, opts: { itemIds?: string[] } = {}, fetchFn: Fetch = fetch) {
  const conn = await getIntegration<ShopifyConfig>(db, orgId, "shopify");
  if (!conn?.config.locationId) return { sent: 0, unchanged: 0, skipped: 0, note: "Shopify is not connected." };
  const links = await db
    .select()
    .from(shopLinks)
    .where(and(eq(shopLinks.orgId, orgId), eq(shopLinks.provider, "shopify"), opts.itemIds?.length ? inArray(shopLinks.itemId, opts.itemIds) : undefined));
  if (!links.length) return { sent: 0, unchanged: 0, skipped: 0, note: "No products are matched to the store yet." };
  const want = await availableToSell(db, orgId, links.map((l) => l.itemId));
  let sent = 0;
  let unchanged = 0;
  let skipped = 0;
  const problems: string[] = [];
  try {
    for (let i = 0; i < links.length; i += 50) {
      const chunk = links.slice(i, i + 50);
      const levels = await shopifyGraphql<{ nodes: ({ id: string; inventoryLevel: { quantities: { name: string; quantity: number }[] } | null } | null)[] }>(
        db,
        orgId,
        LEVELS,
        { ids: chunk.map((l) => l.inventoryItemId), loc: conn.config.locationId },
        fetchFn,
      );
      const now = new Map(levels.nodes.filter((n): n is NonNullable<typeof n> => !!n).map((n) => [n.id, n.inventoryLevel ? (n.inventoryLevel.quantities.find((q) => q.name === "available")?.quantity ?? 0) : null]));
      const quantities = [];
      for (const l of chunk) {
        const current = now.get(l.inventoryItemId);
        const qty = want.get(l.itemId) ?? 0;
        if (current === undefined || current === null) {
          skipped++;
          continue;
        }
        if (current === qty) {
          unchanged++;
          continue;
        }
        quantities.push({ inventoryItemId: l.inventoryItemId, locationId: conn.config.locationId, quantity: qty, changeFromQuantity: current });
      }
      if (!quantities.length) continue;
      const r = await shopifyGraphql<{ inventorySetQuantities: { userErrors: { message: string }[] } }>(
        db,
        orgId,
        SET,
        { input: { name: "available", reason: "correction", referenceDocumentUri: `kitwise://stock/${today()}`, quantities } },
        fetchFn,
      );
      if (r.inventorySetQuantities.userErrors.length) {
        problems.push(...r.inventorySetQuantities.userErrors.map((e) => e.message));
        continue;
      }
      sent += quantities.length;
      for (const q of quantities) {
        const link = chunk.find((l) => l.inventoryItemId === q.inventoryItemId)!;
        await db.update(shopLinks).set({ lastQty: q.quantity, lastSentAt: new Date(), updatedAt: new Date() }).where(eq(shopLinks.id, link.id));
      }
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    await markIntegration(db, orgId, "shopify", why);
    await patchIntegrationConfig(db, orgId, "shopify", { lastSyncAt: new Date().toISOString(), lastSyncNote: why });
    return { sent, unchanged, skipped, note: why };
  }
  const note = problems.length ? problems.slice(0, 3).join("; ") : skipped ? `${skipped} not stocked at the chosen Shopify location` : null;
  await patchIntegrationConfig(db, orgId, "shopify", { lastSyncAt: new Date().toISOString(), lastSyncNote: note });
  await markIntegration(db, orgId, "shopify", null);
  return { sent, unchanged, skipped, note };
}

type ShopifyAddress = { name?: string | null; first_name?: string | null; last_name?: string | null; company?: string | null; address1?: string | null; address2?: string | null; city?: string | null; province_code?: string | null; province?: string | null; zip?: string | null; country_code?: string | null; country?: string | null; phone?: string | null };
export type ShopifyOrder = {
  id: number | string;
  name?: string;
  email?: string | null;
  contact_email?: string | null;
  phone?: string | null;
  created_at?: string;
  note?: string | null;
  financial_status?: string | null;
  currency?: string;
  total_tax?: string | null;
  customer?: { email?: string | null; first_name?: string | null; last_name?: string | null; phone?: string | null } | null;
  billing_address?: ShopifyAddress | null;
  shipping_address?: ShopifyAddress | null;
  line_items?: { id: number | string; variant_id?: number | string | null; sku?: string | null; title?: string; name?: string; quantity: number; price: string; total_discount?: string | null; discount_allocations?: { amount: string }[] }[];
  shipping_lines?: { price?: string; discounted_price?: string; title?: string }[];
};

function address(a: ShopifyAddress | null | undefined): Address | null {
  if (!a?.address1) return null;
  return { line1: a.address1 ?? undefined, line2: a.address2 ?? undefined, city: a.city ?? undefined, state: a.province_code ?? a.province ?? undefined, postalCode: a.zip ?? undefined, country: a.country_code ?? a.country ?? undefined };
}

/**
 * A new order from Shopify becomes a draft order: the customer matched by
 * email or made, each line matched to a product by the listing it came from
 * or its SKU, Shopify's shipping charge as freight. Lines that match nothing
 * are listed in the office note. Then stock levels go back for what it took.
 */
export async function receiveShopifyOrder(db: DbOrTx, orgId: string, order: ShopifyOrder, eventId: string) {
  const [fresh] = await db.insert(inboundEvents).values({ orgId, provider: "shopify", eventId, topic: "orders/create", status: "done" }).onConflictDoNothing().returning();
  if (!fresh) return { duplicate: true as const };
  const externalRef = String(order.id);
  const [existing] = await db
    .select()
    .from(salesOrders)
    .where(and(eq(salesOrders.orgId, orgId), eq(salesOrders.source, "shopify"), eq(salesOrders.externalRef, externalRef)));
  if (existing) {
    await db.update(inboundEvents).set({ status: "skipped", note: "Order already here", refType: "order", refId: existing.id }).where(eq(inboundEvents.id, fresh.id));
    return { duplicate: true as const, order: existing };
  }
  const actor = { orgId, userId: await ownerOf(db, orgId) };
  const email = order.email || order.contact_email || order.customer?.email;
  if (!email) {
    await db.update(inboundEvents).set({ status: "failed", note: "No email on the order" }).where(eq(inboundEvents.id, fresh.id));
    return { failed: "No email on the order" };
  }
  const bill = order.billing_address ?? order.shipping_address;
  const person = bill?.name || [order.customer?.first_name, order.customer?.last_name].filter(Boolean).join(" ") || null;
  const { customer } = await findOrCreateWebCustomer(db, actor, {
    company: bill?.company ?? order.shipping_address?.company ?? null,
    name: person,
    email,
    phone: order.phone ?? bill?.phone ?? order.customer?.phone ?? null,
    address: address(order.shipping_address ?? order.billing_address),
  });
  const links = await db.select().from(shopLinks).where(and(eq(shopLinks.orgId, orgId), eq(shopLinks.provider, "shopify")));
  const ours = await db.select({ id: items.id, sku: items.sku }).from(items).where(eq(items.orgId, orgId));
  const lines: OrderLineInput[] = [];
  const unmatched: string[] = [];
  for (const li of order.line_items ?? []) {
    const variantGid = li.variant_id ? `gid://shopify/ProductVariant/${li.variant_id}` : null;
    const itemId = links.find((l) => l.variantId === variantGid)?.itemId ?? ours.find((i) => li.sku && i.sku.toLowerCase() === li.sku.trim().toLowerCase())?.id;
    if (!itemId) {
      unmatched.push(`${li.quantity} × ${li.name ?? li.title ?? li.sku ?? "item"}`);
      continue;
    }
    const discount = (li.discount_allocations ?? []).reduce((s, d) => s + Number(d.amount), 0) || Number(li.total_discount ?? 0);
    const unit = round4(Number(li.price) - (li.quantity ? discount / li.quantity : 0));
    lines.push({ itemId, qty: li.quantity, unitPrice: unit > 0 ? unit : null, description: li.name ?? li.title ?? null });
  }
  const freight = round4((order.shipping_lines ?? []).reduce((s, l) => s + Number(l.discounted_price ?? l.price ?? 0), 0));
  const notes = [
    `From Shopify ${order.name ?? externalRef}${order.financial_status ? `, ${order.financial_status.replace(/_/g, " ")} there` : ""}.`,
    Number(order.total_tax) ? `Shopify collected ${order.total_tax} ${order.currency ?? ""} tax.`.replace(/\s+\./, ".") : null,
    unmatched.length ? `Not matched to a product: ${unmatched.join(", ")}.` : null,
  ]
    .filter(Boolean)
    .join(" ");
  const created = await createOrder(db, actor, {
    customerId: customer.id,
    customerPo: order.name ?? `Shopify ${externalRef}`,
    orderDate: order.created_at?.slice(0, 10) ?? today(),
    shipTo: address(order.shipping_address),
    freight,
    notes: order.note ?? null,
    internalNotes: notes,
    lines,
    allowEmpty: true,
    source: "shopify",
    externalRef,
  });
  await db.update(inboundEvents).set({ refType: "order", refId: created.id, note: unmatched.length ? `${unmatched.length} lines not matched` : null }).where(eq(inboundEvents.id, fresh.id));
  await audit(db, { ...actor, action: "shopify.order", entityType: "order", entityId: created.id, data: { shopifyId: externalRef, name: order.name, unmatched: unmatched.length } });
  return { order: created, itemIds: lines.map((l) => l.itemId), unmatched };
}

export function shopifyConfigured(conn: { config: ShopifyConfig; secrets: Record<string, string> | null } | null) {
  return !!conn?.config.shop && !!conn.secrets && (!!conn.secrets.accessToken || !!conn.config.clientId);
}
