CREATE TYPE "public"."trigger_kind" AS ENUM('question', 'thread_reply');--> statement-breakpoint
CREATE TABLE "run_trigger" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "run_trigger_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"event_id" bigint NOT NULL,
	"discussion_id" text NOT NULL,
	"note_id" bigint NOT NULL,
	"kind" "trigger_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_trigger_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
ALTER TABLE "run_trigger" ADD CONSTRAINT "run_trigger_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_trigger" ADD CONSTRAINT "run_trigger_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_trigger_run" ON "run_trigger" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "event_unprocessed_note" ON "event" USING btree ("change_request_id","id") WHERE kind = 'note' and processed_at is null;