ALTER TABLE "campaigns" ALTER COLUMN "starts_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ALTER COLUMN "ends_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "badge_label" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "show_countdown" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- The badge was hard-coded until now: a campaign saved before this keeps it
-- until the admin clears the field, so the deploy itself changes nothing.
UPDATE "campaigns" SET "badge_label" = 'بلک فرایدی';
