import { date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { base, ts } from "./_shared";
import { orgs, users } from "./platform";

/**
 * AI where it pays: documents read into proposals a person confirms, and the
 * flags an owner has put aside for a while.
 */

export const READ_KINDS = ["bill", "order"] as const;
export type ReadKind = (typeof READ_KINDS)[number];
export const READ_STATUSES = ["ready", "confirmed", "discarded", "failed"] as const;
export type ReadStatus = (typeof READ_STATUSES)[number];
export const READ_SOURCES = ["upload", "portal"] as const;

/**
 * A vendor's bill or a customer's purchase order, read from its PDF or photo.
 * `extracted` is what the page says; `proposal` is what it matched in our
 * records. Nothing is written to the books or the orders until a person
 * confirms, and then `resultType`/`resultId` name what was made.
 */
export const documentReads = pgTable(
  "document_reads",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: READ_KINDS }).notNull(),
    status: text("status", { enum: READ_STATUSES }).notNull().default("ready"),
    source: text("source", { enum: READ_SOURCES }).notNull().default("upload"),
    filename: text("filename").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull().default(0),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    pages: integer("pages"),
    /** How it was read: by the language model, from the PDF's own text, or not at all (a photo with no model). */
    reader: text("reader", { enum: ["model", "text", "none"] }).notNull(),
    model: text("model"),
    extracted: jsonb("extracted").$type<Record<string, unknown>>().notNull().default({}),
    proposal: jsonb("proposal").$type<Record<string, unknown>>().notNull().default({}),
    /** A draft order the read belongs to (a PO sent through the portal), filled in on confirmation. */
    orderId: uuid("order_id"),
    resultType: text("result_type"),
    resultId: uuid("result_id"),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    confirmedBy: uuid("confirmed_by").references(() => users.id, { onDelete: "set null" }),
    confirmedAt: ts("confirmed_at"),
  },
  (t) => [index("document_reads_org").on(t.orgId, t.kind, t.status), index("document_reads_sha").on(t.orgId, t.sha256)],
);

/** A flag put aside: hidden until the day given, then shown again if it still holds. */
export const flagDismissals = pgTable(
  "flag_dismissals",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    until: date("until").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("flag_dismissals_key").on(t.orgId, t.key)],
);
