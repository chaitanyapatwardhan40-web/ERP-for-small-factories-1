import { index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { base, ts } from "./_shared";
import { orgs } from "./platform";
import { customers } from "./parties";
import { items } from "./items";
import { workOrders } from "./production";
import { shipmentLines } from "./shipping";

/**
 * What a customer calls a part. Their BOM comes in their numbers; this is how
 * a line on it finds the part here, and what their paperwork prints.
 */
export const customerParts = pgTable(
  "customer_parts",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    partNumber: text("part_number").notNull(),
    description: text("description"),
  },
  (t) => [uniqueIndex("customer_parts_customer_number").on(t.orgId, t.customerId, t.partNumber), index("customer_parts_item").on(t.itemId)],
);

/**
 * One finished unit. It is numbered when its job is completed, belongs to the
 * job's lot, and is tied to the shipment line it leaves on.
 */
export const serials = pgTable(
  "serials",
  {
    ...base,
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    serial: text("serial").notNull(),
    workOrderId: uuid("work_order_id").references(() => workOrders.id, { onDelete: "set null" }),
    /** The lot it is stocked under: the job's number unless another was given at completion. */
    lotNumber: text("lot_number"),
    /** The shipment line it is packed on; shipped once shippedAt is set. */
    shipmentLineId: uuid("shipment_line_id").references(() => shipmentLines.id, { onDelete: "set null" }),
    shippedAt: ts("shipped_at"),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("serials_item_serial").on(t.orgId, t.itemId, t.serial), index("serials_wo").on(t.workOrderId), index("serials_line").on(t.shipmentLineId)],
);
