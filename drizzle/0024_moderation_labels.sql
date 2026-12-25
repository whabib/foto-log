CREATE TABLE "moderation_label" (
	"src" text NOT NULL,
	"uri" text NOT NULL,
	"val" text NOT NULL,
	"neg" boolean DEFAULT false NOT NULL,
	"cid" text,
	"subject_did" text NOT NULL,
	"collection" text,
	"rkey" text,
	"cts" timestamp with time zone NOT NULL,
	"exp" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moderation_label_src_uri_val_pk" PRIMARY KEY("src","uri","val")
);
--> statement-breakpoint
CREATE TABLE "moderation_override" (
	"subject" text PRIMARY KEY NOT NULL,
	"action" text NOT NULL,
	"by" text NOT NULL,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "moderation_removed_image" (
	"did" text NOT NULL,
	"cid" text NOT NULL,
	"subject" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moderation_removed_image_did_cid_subject_pk" PRIMARY KEY("did","cid","subject")
);
--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "labels_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "labels_lookup_after" text;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "labels_looked_up" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Members from before moderation labels are already in lists; keep them there until their first lookup.
UPDATE "member" SET "labels_looked_up" = true;--> statement-breakpoint
ALTER TABLE "photo_index" ADD COLUMN "post_cid" text;--> statement-breakpoint
CREATE INDEX "moderation_label_subject_idx" ON "moderation_label" USING btree ("subject_did","rkey");--> statement-breakpoint
CREATE INDEX "moderation_removed_image_subject_idx" ON "moderation_removed_image" USING btree ("subject");--> statement-breakpoint
CREATE VIEW "public"."flagged_photo" AS (
  SELECT p.did, p.rkey, bool_or(f.hide) AS hide
  FROM photo_index p
  JOIN (
    SELECT l.subject_did, l.collection, l.rkey, l.cid, l.val IN ('!hide', '!takedown', '!suspend') AS hide
    FROM moderation_label l
    WHERE NOT l.neg AND (l.exp IS NULL OR l.exp > now()) AND l.val NOT IN ('!no-promote', '!no-unauthenticated', 'impersonation', 'rumor')
      AND NOT EXISTS (SELECT 1 FROM moderation_override o WHERE o.subject = l.uri AND o.action = 'show')
    UNION ALL
    SELECT split_part(o.subject, '/', 3), split_part(o.subject, '/', 4), split_part(o.subject, '/', 5), NULL, true
    FROM moderation_override o WHERE o.action = 'hide' AND o.subject LIKE 'at://%'
    UNION ALL
    SELECT m.did, NULL, NULL, NULL, false FROM member m WHERE NOT m.labels_looked_up
  ) f ON f.subject_did = p.did AND (
    f.collection IS NULL
    OR (f.collection = 'app.bsky.feed.post' AND f.rkey = p.post_rkey
        AND (f.cid IS NULL OR p.post_cid IS NULL OR f.cid = p.post_cid))
    OR (f.collection = 'com.foto-log.photo' AND f.rkey = p.rkey AND (f.cid IS NULL OR f.cid = p.cid))
  )
  GROUP BY p.did, p.rkey);--> statement-breakpoint
CREATE VIEW "public"."hidden_member" AS (
  SELECT did FROM banned_member
  UNION
  SELECT l.subject_did FROM moderation_label l
  WHERE l.collection IS NULL AND NOT l.neg AND l.val IN ('!hide', '!takedown', '!suspend')
    AND (l.exp IS NULL OR l.exp > now())
    AND NOT EXISTS (SELECT 1 FROM moderation_override o WHERE o.subject = l.uri AND o.action = 'show')
  UNION
  SELECT subject FROM moderation_override WHERE action = 'hide' AND subject LIKE 'did:%');--> statement-breakpoint
CREATE VIEW "public"."unlisted_member" AS (
  SELECT did FROM hidden_member
  UNION
  SELECT did FROM member WHERE NOT labels_looked_up);