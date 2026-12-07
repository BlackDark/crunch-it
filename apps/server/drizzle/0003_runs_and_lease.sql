CREATE TYPE "public"."run_kind" AS ENUM('review', 'full_review', 'reply', 'cleanup');--> statement-breakpoint
CREATE TYPE "public"."run_state" AS ENUM('queued', 'retry_wait', 'running', 'publishing', 'completed', 'skipped', 'cancelled', 'superseded', 'failed', 'budget_exceeded');--> statement-breakpoint
CREATE TABLE "run" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "run_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"change_request_id" bigint NOT NULL,
	"kind" "run_kind" NOT NULL,
	"kind_class" text GENERATED ALWAYS AS (case when kind in ('review', 'full_review') then 'review' when kind = 'reply' then 'reply' else 'cleanup' end) STORED NOT NULL,
	"explicit" boolean DEFAULT false NOT NULL,
	"authorised_head_sha" text,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" "run_state" DEFAULT 'queued' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"not_before" timestamp with time zone NOT NULL,
	"max_wait_at" timestamp with time zone NOT NULL,
	"cancel_requested_at" timestamp with time zone,
	"base_sha" text,
	"head_sha" text,
	"plan" jsonb,
	"stop_reason" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "change_request" ADD COLUMN "is_fork" boolean;--> statement-breakpoint
ALTER TABLE "change_request" ADD COLUMN "paused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "change_request" ADD COLUMN "lease_owner" text;--> statement-breakpoint
ALTER TABLE "change_request" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "change_request" ADD COLUMN "lease_heartbeat_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "change_request" ADD COLUMN "lease_epoch" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_change_request_id_change_request_id_fk" FOREIGN KEY ("change_request_id") REFERENCES "public"."change_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "run_one_queued_per_kind_class" ON "run" USING btree ("change_request_id","kind_class") WHERE state = 'queued';--> statement-breakpoint
CREATE UNIQUE INDEX "run_one_active_per_change_request" ON "run" USING btree ("change_request_id") WHERE state in ('running', 'publishing');--> statement-breakpoint
CREATE INDEX "run_due" ON "run" USING btree ("state","not_before");