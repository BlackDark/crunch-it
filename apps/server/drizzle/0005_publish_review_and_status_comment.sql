CREATE TYPE "public"."finding_state" AS ENUM('pending', 'open', 'fixed', 'dismissed', 'retired');--> statement-breakpoint
CREATE TABLE "finding" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finding_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"change_request_id" bigint NOT NULL,
	"first_run_id" bigint NOT NULL,
	"severity" text NOT NULL,
	"category" text NOT NULL,
	"message" text NOT NULL,
	"suggestion" text,
	"path" text NOT NULL,
	"start_line" integer NOT NULL,
	"end_line" integer NOT NULL,
	"side" text NOT NULL,
	"state" "finding_state" DEFAULT 'pending' NOT NULL,
	"last_seen_head_sha" text,
	"discussion_id" text,
	"note_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "change_request" ADD COLUMN "status_comment_id" bigint;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "bulk_published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "finding" ADD CONSTRAINT "finding_change_request_id_change_request_id_fk" FOREIGN KEY ("change_request_id") REFERENCES "public"."change_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finding" ADD CONSTRAINT "finding_first_run_id_run_id_fk" FOREIGN KEY ("first_run_id") REFERENCES "public"."run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finding_change_request" ON "finding" USING btree ("change_request_id");