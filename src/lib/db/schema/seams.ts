import { boolean, date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { base, money, qty, ts } from "./_shared";
import { orgs, users } from "./platform";
import { customers } from "./parties";
import { items } from "./items";
import { shipments } from "./shipping";

/**
 * The seams: the outside services a company connects (the label service, the
 * web shop), labels bought for shipments, the customer portal's sign-in links,
 * and the API with its keys and outgoing webhooks.
 */

export const INTEGRATION_KINDS = ["easypost", "shopify", "stripe"] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

/** One row per company and service. Keys are sealed (src/lib/secrets.ts): never shown again, never exported, never copied. */
export const integrations = pgTable(
  "integrations",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: INTEGRATION_KINDS }).notNull(),
    /** What is safe to show: the shop address, the client id, the locations, the webhook ids, when it last synced. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    secretSealed: text("secret_sealed"),
    status: text("status", { enum: ["connected", "error"] })
      .notNull()
      .default("connected"),
    lastError: text("last_error"),
    connectedBy: uuid("connected_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("integrations_org_kind").on(t.orgId, t.kind)],
);

export const LABEL_STATUSES = ["bought", "voiding", "voided", "void_refused"] as const;

/** A shipping label bought for a shipment. A voided label stays as history; at most one is live. */
export const shipmentLabels = pgTable(
  "shipment_labels",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    shipmentId: uuid("shipment_id")
      .notNull()
      .references(() => shipments.id, { onDelete: "cascade" }),
    /** easypost, or sample: a made-up label for the sample companies, never valid for shipping. */
    provider: text("provider", { enum: ["easypost", "sample"] }).notNull(),
    providerShipmentId: text("provider_shipment_id"),
    carrier: text("carrier").notNull(),
    service: text("service").notNull(),
    rate: money("rate").notNull().default(0),
    currency: text("currency").notNull().default("USD"),
    trackingCode: text("tracking_code").notNull(),
    trackingUrl: text("tracking_url"),
    /** The label file at the provider; a sample label is drawn by /api/labels/[id]. */
    labelUrl: text("label_url"),
    status: text("status", { enum: LABEL_STATUSES }).notNull().default("bought"),
    trackingStatus: text("tracking_status"),
    trackingAt: ts("tracking_at"),
    estDelivery: date("est_delivery"),
    weightOz: qty("weight_oz").notNull().default(0),
    lengthIn: qty("length_in").notNull().default(0),
    widthIn: qty("width_in").notNull().default(0),
    heightIn: qty("height_in").notNull().default(0),
    /** Bought with a test key: EasyPost's test labels cost nothing and ship nothing. */
    test: boolean("test").notNull().default(false),
    /** The label's cost was added to the shipment's freight charge, so voiding it takes it off again. */
    chargedToCustomer: boolean("charged_to_customer").notNull().default(false),
    /** Email the tracking to the customer when the shipment goes; notifiedAt says it went. */
    notifyCustomer: boolean("notify_customer").notNull().default(true),
    notifiedAt: ts("notified_at"),
    boughtBy: uuid("bought_by").references(() => users.id, { onDelete: "set null" }),
    voidedAt: ts("voided_at"),
  },
  (t) => [index("shipment_labels_shipment").on(t.shipmentId), index("shipment_labels_tracking").on(t.orgId, t.trackingCode)],
);

/** A sign-in link for the customer portal, sent to one address at one customer. Used once. */
export const portalLinks = pgTable(
  "portal_links",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("portal_links_token").on(t.tokenHash), index("portal_links_customer").on(t.orgId, t.customerId)],
);

/** A product matched to its listing in a web shop, so stock levels can go back. */
export const shopLinks = pgTable(
  "shop_links",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["shopify"] }).notNull(),
    variantId: text("variant_id").notNull(),
    inventoryItemId: text("inventory_item_id").notNull(),
    sku: text("sku").notNull(),
    lastQty: qty("last_qty"),
    lastSentAt: ts("last_sent_at"),
  },
  (t) => [uniqueIndex("shop_links_org_item").on(t.orgId, t.provider, t.itemId)],
);

/** Calls from outside services (an order from Shopify, a tracking update), kept once each so a retry does nothing twice. */
export const inboundEvents = pgTable(
  "inbound_events",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    topic: text("topic").notNull(),
    status: text("status", { enum: ["done", "skipped", "failed"] }).notNull(),
    note: text("note"),
    refType: text("ref_type"),
    refId: uuid("ref_id"),
  },
  (t) => [uniqueIndex("inbound_events_once").on(t.orgId, t.provider, t.eventId), index("inbound_events_recent").on(t.orgId, t.createdAt)],
);

/** A key for the REST API. Only a hash is kept; the key is shown once when made. */
export const apiKeys = pgTable(
  "api_keys",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The first characters, to tell keys apart: kw_live_3f9a or kw_test_… on a practice copy. */
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    access: text("access", { enum: ["read", "write"] })
      .notNull()
      .default("write"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    lastUsedAt: ts("last_used_at"),
    revokedAt: ts("revoked_at"),
  },
  (t) => [uniqueIndex("api_keys_hash").on(t.keyHash), index("api_keys_org").on(t.orgId)],
);

/** One line per API call: what was asked, the answer's status, how long it took. Kept 30 days. */
export const apiRequests = pgTable(
  "api_requests",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    keyId: uuid("key_id").references(() => apiKeys.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    path: text("path").notNull(),
    status: integer("status").notNull(),
    ms: integer("ms").notNull().default(0),
  },
  (t) => [index("api_requests_key_time").on(t.keyId, t.createdAt), index("api_requests_org_time").on(t.orgId, t.createdAt)],
);

export const WEBHOOK_EVENTS = ["order.confirmed", "shipment.shipped", "invoice.created", "receipt.created", "payment.received"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Where the company's own systems want to hear about events. Each delivery is signed with the endpoint's secret. */
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    events: jsonb("events").$type<string[]>().notNull().default([]),
    secretSealed: text("secret_sealed").notNull(),
    active: boolean("active").notNull().default(true),
    description: text("description"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("webhook_endpoints_org").on(t.orgId)],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status", { enum: ["pending", "delivered", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at"),
    responseCode: integer("response_code"),
    lastError: text("last_error"),
    deliveredAt: ts("delivered_at"),
  },
  (t) => [index("webhook_deliveries_due").on(t.status, t.nextAttemptAt), index("webhook_deliveries_endpoint").on(t.endpointId, t.createdAt)],
);
