CREATE TABLE "notification_channel" (
	"did" text NOT NULL,
	"kind" text NOT NULL,
	"address_enc" text NOT NULL,
	"address_hash" text NOT NULL,
	"verified_at" timestamp with time zone,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"code_attempts" integer DEFAULT 0 NOT NULL,
	"opted_out_at" timestamp with time zone,
	"disabled_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_channel_did_kind_pk" PRIMARY KEY("did","kind")
);
--> statement-breakpoint
CREATE TABLE "notification_code_send" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_code_send_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"did" text NOT NULL,
	"kind" text NOT NULL,
	"address_hash" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_pref" (
	"did" text NOT NULL,
	"event" text NOT NULL,
	"channel" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_pref_did_event_channel_pk" PRIMARY KEY("did","event","channel")
);
--> statement-breakpoint
CREATE TABLE "notification_sent" (
	"event_key" text NOT NULL,
	"recipient_did" text NOT NULL,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"provider_id" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_sent_event_key_recipient_did_channel_pk" PRIMARY KEY("event_key","recipient_did","channel")
);
--> statement-breakpoint
CREATE INDEX "notification_channel_address_hash_idx" ON "notification_channel" USING btree ("address_hash");--> statement-breakpoint
CREATE INDEX "notification_code_send_did_idx" ON "notification_code_send" USING btree ("did","kind","sent_at");--> statement-breakpoint
CREATE INDEX "notification_code_send_address_idx" ON "notification_code_send" USING btree ("address_hash","sent_at");--> statement-breakpoint
CREATE INDEX "notification_sent_recipient_idx" ON "notification_sent" USING btree ("recipient_did","channel","sent_at");--> statement-breakpoint
CREATE INDEX "notification_sent_sent_at_idx" ON "notification_sent" USING btree ("sent_at");