ALTER TABLE "quote_lines" ADD COLUMN "part_no" text;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "revision" text;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "estimate" jsonb;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "breaks" jsonb DEFAULT '[]'::jsonb NOT NULL;