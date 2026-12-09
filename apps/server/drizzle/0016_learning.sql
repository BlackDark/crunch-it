CREATE TYPE "public"."learning_scope" AS ENUM('project', 'group');--> statement-breakpoint
CREATE TYPE "public"."learning_source" AS ENUM('command', 'finding', 'cli');--> statement-breakpoint
CREATE TYPE "public"."learning_state" AS ENUM('pending', 'active', 'disabled', 'expired');--> statement-breakpoint
CREATE SEQUENCE "public"."learning_reset_id" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "learning" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "learning_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"forge_instance_id" bigint NOT NULL,
	"scope" "learning_scope" NOT NULL,
	"project_id" bigint,
	"group_path" text,
	"text" text NOT NULL,
	"state" "learning_state" NOT NULL,
	"state_before_reset" "learning_state",
	"source" "learning_source" NOT NULL,
	"source_event_id" bigint,
	"source_finding_id" bigint,
	"author" text NOT NULL,
	"confirmed_by" text,
	"confirmed_at" timestamp with time zone,
	"last_applied_at" timestamp with time zone,
	"reset_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_source_event_id_unique" UNIQUE("source_event_id"),
	CONSTRAINT "learning_source_finding_id_unique" UNIQUE("source_finding_id"),
	CONSTRAINT "learning_scope_target" CHECK ((scope = 'project' and project_id is not null and group_path is null) or (scope = 'group' and project_id is null and group_path is not null))
);
--> statement-breakpoint
ALTER TABLE "event" ADD COLUMN "reply" text;--> statement-breakpoint
ALTER TABLE "finding" ADD COLUMN "dismissed_by" bigint;--> statement-breakpoint
ALTER TABLE "finding" ADD COLUMN "learning_offered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "learning" ADD CONSTRAINT "learning_forge_instance_id_forge_instance_id_fk" FOREIGN KEY ("forge_instance_id") REFERENCES "public"."forge_instance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning" ADD CONSTRAINT "learning_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning" ADD CONSTRAINT "learning_source_event_id_event_id_fk" FOREIGN KEY ("source_event_id") REFERENCES "public"."event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning" ADD CONSTRAINT "learning_source_finding_id_finding_id_fk" FOREIGN KEY ("source_finding_id") REFERENCES "public"."finding"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "learning_project" ON "learning" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "learning_group" ON "learning" USING btree ("forge_instance_id","state");