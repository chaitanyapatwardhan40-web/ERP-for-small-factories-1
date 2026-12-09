ALTER TABLE "billing" ADD COLUMN "trial_mail_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing" ADD COLUMN "locked_mail_at" timestamp with time zone;