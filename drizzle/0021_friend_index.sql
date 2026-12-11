CREATE TABLE "friend_index" (
	"owner_did" text NOT NULL,
	"subject_did" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"indexed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friend_index_owner_did_subject_did_pk" PRIMARY KEY("owner_did","subject_did")
);
--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "friends_indexed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "friend_index_subject_did_idx" ON "friend_index" USING btree ("subject_did");