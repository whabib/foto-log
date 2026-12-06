ALTER TABLE "pds_signup" ADD COLUMN "email_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pds_signup" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "pds_signup" ADD COLUMN "session" text;--> statement-breakpoint
ALTER TABLE "pds_signup" ADD COLUMN "confirmation_sent_at" timestamp with time zone;--> statement-breakpoint
-- Accounts made before email confirmation existed count as confirmed.
UPDATE "pds_signup" SET "email_confirmed_at" = "created_at";
