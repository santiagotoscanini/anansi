ALTER TABLE "attachments" ADD COLUMN "meta" jsonb;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "meta" jsonb;--> statement-breakpoint
ALTER TABLE "journal_mentions" ADD COLUMN "tagged" boolean DEFAULT false NOT NULL;