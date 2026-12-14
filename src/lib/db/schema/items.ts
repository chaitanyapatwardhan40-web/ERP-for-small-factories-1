import {
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  index,
} from "drizzle-orm/pg-core";
import { base, money, pct, qty, ts } from "./_shared";
import { orgs } from "./platform";
import { customers, vendors } from "./parties";

export const ITEM_TYPES = ["make", "buy", "phantom", "service"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const workCenters = pgTable(
  "work_centers",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    hourlyRate: money("hourly_rate").notNull().default(0),
    capacityHoursPerDay: qty("capacity_hours_per_day").notNull().default(8),
    active: boolean("active").notNull().default(true),
  },
  (t) => [uniqueIndex("work_centers_org_code").on(t.orgId, t.code)],
);

export const locations = pgTable(
  "locations",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    type: text("type", {
      enum: ["stock", "wip", "staging", "shipping", "quarantine", "customer"],
    })
      .notNull()
      .default("stock"),
    active: boolean("active").notNull().default(true),
  },
  (t) => [uniqueIndex("locations_org_code").on(t.orgId, t.code)],
);

export const items = pgTable(
  "items",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    type: text("type", { enum: ITEM_TYPES }).notNull().default("buy"),
    uom: text("uom").notNull().default("ea"),
    /** The unit it is bought in, when that is not the unit it is stocked and used in: a bar, a sheet, a spool, a box. */
    purchaseUom: text("purchase_uom"),
    /** How many stock units one purchase unit holds: 144 for a 12 ft bar kept by the inch. */
    purchaseFactor: qty("purchase_factor").notNull().default(1),
    status: text("status", { enum: ["active", "obsolete"] })
      .notNull()
      .default("active"),
    /** Rolled-up standard cost (material + labour + outside + overhead). */
    standardCost: money("standard_cost").notNull().default(0),
    /** Moving weighted-average cost of stock on hand. */
    avgCost: money("avg_cost").notNull().default(0),
    lastCost: money("last_cost").notNull().default(0),
    salesPrice: money("sales_price").notNull().default(0),
    reorderPoint: qty("reorder_point").notNull().default(0),
    reorderQty: qty("reorder_qty").notNull().default(0),
    leadTimeDays: integer("lead_time_days").notNull().default(0),
    preferredVendorId: uuid("preferred_vendor_id").references(() => vendors.id, {
      onDelete: "set null",
    }),
    defaultLocationId: uuid("default_location_id").references(() => locations.id, {
      onDelete: "set null",
    }),
    trackLots: boolean("track_lots").notNull().default(false),
    /** Each finished unit gets its own serial number when the job is completed. */
    trackSerials: boolean("track_serials").notNull().default(false),
    /**
     * The customer who owns this part and sends it in for their builds. Such a
     * part is never bought and carries no cost: its stock is counted but stays
     * off the books.
     */
    ownerCustomerId: uuid("owner_customer_id").references(() => customers.id),
    revision: text("revision").notNull().default("A"),
    drawingNumber: text("drawing_number"),
    category: text("category"),
    barcode: text("barcode"),
    weight: qty("weight").notNull().default(0),
    safetyStock: qty("safety_stock").notNull().default(0),
    minOrderQty: qty("min_order_qty").notNull().default(0),
    /** The usual run quantity of a made part: its setup is spread over this many in the standard cost. */
    batchSize: qty("batch_size").notNull().default(1),
    shelfLifeDays: integer("shelf_life_days"),
    /** Shown on the company's order page. */
    soldOnline: boolean("sold_online").notNull().default(false),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [uniqueIndex("items_org_sku").on(t.orgId, t.sku)],
);

export const bomRevisions = pgTable(
  "bom_revisions",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    rev: text("rev").notNull().default("A"),
    status: text("status", { enum: ["draft", "active", "obsolete"] })
      .notNull()
      .default("draft"),
    notes: text("notes"),
    effectiveFrom: ts("effective_from"),
    /** The file this revision was read from, when it came from a customer's spreadsheet. */
    source: text("source"),
  },
  (t) => [uniqueIndex("bom_rev_item_rev").on(t.orgId, t.itemId, t.rev)],
);

export const bomLines = pgTable(
  "bom_lines",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    bomRevisionId: uuid("bom_revision_id")
      .notNull()
      .references(() => bomRevisions.id, { onDelete: "cascade" }),
    componentItemId: uuid("component_item_id")
      .notNull()
      .references(() => items.id),
    qty: qty("qty").notNull().default(1),
    scrapPct: pct("scrap_pct").notNull().default(0),
    position: integer("position").notNull().default(10),
    refDes: text("ref_des"),
    notes: text("notes"),
    /** The routing step that uses this part; none means the last step. Drives backflush. */
    opSeq: integer("op_seq"),
  },
  (t) => [index("bom_lines_rev").on(t.bomRevisionId)],
);

export const routings = pgTable(
  "routings",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    rev: text("rev").notNull().default("A"),
    status: text("status", { enum: ["draft", "active", "obsolete"] })
      .notNull()
      .default("draft"),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("routings_item_rev").on(t.orgId, t.itemId, t.rev)],
);

export const routingOperations = pgTable(
  "routing_operations",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    routingId: uuid("routing_id")
      .notNull()
      .references(() => routings.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull().default(10),
    name: text("name").notNull(),
    workCenterId: uuid("work_center_id").references(() => workCenters.id, {
      onDelete: "set null",
    }),
    setupHours: qty("setup_hours").notNull().default(0),
    /** Run time per unit, in hours. */
    runHoursPerUnit: qty("run_hours_per_unit").notNull().default(0),
    /** Outside processing (plating, heat treat): vendor and cost per unit. */
    outsideVendorId: uuid("outside_vendor_id").references(() => vendors.id, {
      onDelete: "set null",
    }),
    outsideCostPerUnit: money("outside_cost_per_unit").notNull().default(0),
    instructions: text("instructions"),
    /** Issue this step's materials automatically when it reports finished quantities. */
    backflush: boolean("backflush").notNull().default(false),
  },
  (t) => [index("routing_ops_routing").on(t.routingId)],
);
