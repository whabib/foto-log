ALTER TABLE "moderation_label" DROP CONSTRAINT "moderation_label_src_uri_val_pk";--> statement-breakpoint
ALTER TABLE "moderation_label" ADD CONSTRAINT "moderation_label_identity" UNIQUE NULLS NOT DISTINCT("src","uri","val","cid");--> statement-breakpoint
-- A label lifted from an old version may have replaced a newer version's: look these members up again.
UPDATE "member" SET "labels_checked_at" = NULL, "labels_lookup_after" = NULL WHERE "did" IN (SELECT "subject_did" FROM "moderation_label");
