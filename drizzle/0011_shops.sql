DROP TABLE "daily_sale_lines" CASCADE;--> statement-breakpoint
DROP TABLE "daily_sales" CASCADE;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "batch_size" numeric(14, 4) DEFAULT 1 NOT NULL;--> statement-breakpoint
DELETE FROM "posting_rules" WHERE "event" LIKE 'retail.%';--> statement-breakpoint
UPDATE "billing" SET "edition" = 'trade' WHERE "edition" NOT IN ('make', 'trade', 'services', 'everything');--> statement-breakpoint
UPDATE "orgs" SET "settings" = "settings" || '{"edition":"trade"}'::jsonb WHERE "settings"->>'edition' = 'counter';
