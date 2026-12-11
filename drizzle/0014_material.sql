CREATE TABLE "lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"org_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"lot_number" text NOT NULL,
	"vendor_id" uuid,
	"receipt_id" uuid,
	"received_at" date,
	"qty_received" numeric(14, 4) DEFAULT 0 NOT NULL,
	"notes" text
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "purchase_uom" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "purchase_factor" numeric(14, 4) DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "uom" text;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "stock_factor" numeric(14, 4) DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "work_order_operation_id" uuid;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lots_org_item_lot" ON "lots" USING btree ("org_id","item_id","lot_number");--> statement-breakpoint
-- Stock that already carries a lot number gets its lot record: one per part and number, with what came in under it.
INSERT INTO "lots" ("org_id", "item_id", "lot_number", "received_at", "qty_received")
SELECT t."org_id", t."item_id", t."lot_number", min(t."posted_at")::date, coalesce(sum(t."qty") FILTER (WHERE t."qty" > 0 AND t."type" <> 'move_in'), 0)
FROM "inventory_transactions" t
WHERE t."lot_number" IS NOT NULL AND t."lot_number" <> ''
GROUP BY t."org_id", t."item_id", t."lot_number"
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Who each lot came from and on which receipt: the first receipt that named it.
UPDATE "lots" l SET "receipt_id" = x."receipt_id", "vendor_id" = x."vendor_id", "received_at" = x."received_at"::date
FROM (
	SELECT DISTINCT ON (rl."org_id", rl."item_id", rl."lot_number") rl."org_id", rl."item_id", rl."lot_number", rl."receipt_id", po."vendor_id", r."received_at"
	FROM "receipt_lines" rl
	JOIN "receipts" r ON r."id" = rl."receipt_id"
	JOIN "purchase_orders" po ON po."id" = r."po_id"
	WHERE rl."lot_number" IS NOT NULL AND rl."lot_number" <> ''
	ORDER BY rl."org_id", rl."item_id", rl."lot_number", r."received_at"
) x
WHERE l."org_id" = x."org_id" AND l."item_id" = x."item_id" AND l."lot_number" = x."lot_number";--> statement-breakpoint
-- A PO raised from a job is outside work: each of its lines belongs to the job's step at that vendor, taken in order.
UPDATE "purchase_order_lines" pl SET "work_order_operation_id" = m."op_id"
FROM (
	SELECT l."line_id", s."op_id"
	FROM (
		SELECT pol."id" AS "line_id", po."work_order_id", po."vendor_id", row_number() OVER (PARTITION BY po."work_order_id", po."vendor_id" ORDER BY po."order_date", po."number", pol."line_no") AS n
		FROM "purchase_order_lines" pol
		JOIN "purchase_orders" po ON po."id" = pol."po_id"
		WHERE po."work_order_id" IS NOT NULL AND po."status" <> 'cancelled' AND pol."line_type" = 'item'
	) l
	JOIN (
		SELECT o."id" AS "op_id", o."work_order_id", o."outside_vendor_id", row_number() OVER (PARTITION BY o."work_order_id", o."outside_vendor_id" ORDER BY o."seq") AS n
		FROM "work_order_operations" o
		WHERE o."outside_vendor_id" IS NOT NULL
	) s ON s."work_order_id" = l."work_order_id" AND s."outside_vendor_id" = l."vendor_id" AND s.n = l.n
) m
WHERE pl."id" = m."line_id";--> statement-breakpoint
-- The new table carries org_id: fence it like the rest (migration 0008).
SELECT kitwise_fence_all();
