import { date, pgTable, text, uniqueIndex, uuid, index } from "drizzle-orm/pg-core";
import { base, money, qty, ts } from "./_shared";
import { orgs, users } from "./platform";
import { items, locations } from "./items";
import { vendors } from "./parties";

export const TXN_TYPES = [
  "receipt", // purchase receipt into stock (+)
  "issue", // material issued to a work order (-)
  "complete", // finished goods completed from a work order (+)
  "ship", // shipped to a customer (-)
  "adjust", // count / manual adjustment (+/-)
  "move_out", // transfer between locations (-)
  "move_in", // transfer between locations (+)
  "scrap", // scrapped (-)
  "return", // customer return (+)
] as const;
export type TxnType = (typeof TXN_TYPES)[number];

/**
 * The heart of the system. Append-only: a mistake is corrected by a new
 * transaction with the opposite sign, never by editing. Every other module
 * writes here, and the general ledger posts from the same event.
 */
export const inventoryTransactions = pgTable(
  "inventory_transactions",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    lotNumber: text("lot_number"),
    /** Signed quantity: positive into the location, negative out. */
    qty: qty("qty").notNull(),
    /** Unit cost used for this movement (weighted average at the time). */
    unitCost: money("unit_cost").notNull().default(0),
    type: text("type", { enum: TXN_TYPES }).notNull(),
    refType: text("ref_type"),
    refId: uuid("ref_id"),
    memo: text("memo"),
    postedAt: ts("posted_at").notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    journalEntryId: uuid("journal_entry_id"),
  },
  (t) => [
    index("inv_txn_item").on(t.orgId, t.itemId),
    index("inv_txn_ref").on(t.orgId, t.refType, t.refId),
  ],
);

/**
 * A lot of material as it came in: the heat or lot number on the vendor's
 * paperwork, who it came from and on which receipt. Stock movements carry the
 * number; this row is where the mill cert is attached (an attachment on
 * "lot"), so the cert follows the material to the job and the certificate.
 */
export const lots = pgTable(
  "lots",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    lotNumber: text("lot_number").notNull(),
    vendorId: uuid("vendor_id").references(() => vendors.id, { onDelete: "set null" }),
    /** The receipt it first came in on. */
    receiptId: uuid("receipt_id"),
    receivedAt: date("received_at"),
    /** In stock units, over every receipt of the lot. */
    qtyReceived: qty("qty_received").notNull().default(0),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("lots_org_item_lot").on(t.orgId, t.itemId, t.lotNumber)],
);
