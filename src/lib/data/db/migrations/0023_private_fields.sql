CREATE TABLE "storage_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"key_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "important_dates" ALTER COLUMN "month" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "important_dates" ALTER COLUMN "day" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "important_dates" ALTER COLUMN "year" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "life_chapters" ALTER COLUMN "start_day" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "life_chapters" ALTER COLUMN "end_day" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "ticktick_connections" ALTER COLUMN "time_zone" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "birth_date" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "life_expectancy_years" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "life_expectancy_years" DROP DEFAULT;