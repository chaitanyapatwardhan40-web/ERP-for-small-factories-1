import { boolean, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { base, money, qty, ts } from "./_shared";
import { orgs, users } from "./platform";
import { items, locations } from "./items";
import { employees } from "./production";

export const DEVICE_KINDS = ["shared", "personal"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/**
 * A phone or tablet set up for the front line (/go). The device carries a
 * signed cookie; the people using it sign in with their PIN. A shared tablet
 * signs its person out quickly; a personal phone keeps them for the shift.
 */
export const devices = pgTable(
  "devices",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind", { enum: DEVICE_KINDS }).notNull().default("shared"),
    /** Where receiving, moves and counts on this device start. */
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    /** One-time code for setting the device up from a link or QR; cleared when used. */
    joinCode: text("join_code"),
    joinExpiresAt: ts("join_expires_at"),
    enrolledAt: ts("enrolled_at"),
    lastSeenAt: ts("last_seen_at"),
    revokedAt: ts("revoked_at"),
    /** Wrong PINs in a row; a few too many locks the PIN pad for a minute. */
    failedPins: integer("failed_pins").notNull().default(0),
    lockedUntil: ts("locked_until"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("devices_org").on(t.orgId), uniqueIndex("devices_join_code").on(t.joinCode)],
);

export const COUNT_STATUSES = ["open", "review", "posted", "cancelled"] as const;
export type CountStatus = (typeof COUNT_STATUSES)[number];

/** A cycle count: one sheet of item and location lines, counted blind and posted as adjustments. */
export const countSessions = pgTable(
  "count_sessions",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    number: text("number").notNull(),
    status: text("status", { enum: COUNT_STATUSES }).notNull().default("open"),
    /** What the sheet covers, in words: a location, a class, what is due. */
    scope: text("scope").notNull(),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    abcClass: text("abc_class"),
    /** Counters do not see the book quantity. */
    blind: boolean("blind").notNull().default(true),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    postedAt: ts("posted_at"),
    postedBy: uuid("posted_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("count_sessions_org_number").on(t.orgId, t.number), index("count_sessions_status").on(t.orgId, t.status)],
);

export const COUNT_LINE_STATUSES = ["pending", "counted", "recount", "posted"] as const;
export type CountLineStatus = (typeof COUNT_LINE_STATUSES)[number];

export const countLines = pgTable(
  "count_lines",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => countSessions.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    lotNumber: text("lot_number"),
    abcClass: text("abc_class"),
    status: text("status", { enum: COUNT_LINE_STATUSES }).notNull().default("pending"),
    /** On hand by the book when the count was entered; the variance is measured against it. */
    bookQty: qty("book_qty"),
    countedQty: qty("counted_qty"),
    /** Average cost when counted, for the value of the variance. */
    unitCost: money("unit_cost").notNull().default(0),
    countedAt: ts("counted_at"),
    countedBy: uuid("counted_by").references(() => employees.id, { onDelete: "set null" }),
    countedByUser: uuid("counted_by_user").references(() => users.id, { onDelete: "set null" }),
    /** Found on the shelf but not on the sheet. */
    added: boolean("added").notNull().default(false),
    note: text("note"),
  },
  (t) => [index("count_lines_session").on(t.sessionId), index("count_lines_item").on(t.orgId, t.itemId)],
);
