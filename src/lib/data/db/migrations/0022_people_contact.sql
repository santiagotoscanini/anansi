ALTER TABLE "people" ADD COLUMN "nickname" text;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "contact" jsonb;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "contact_link" jsonb;