CREATE TYPE "public"."profile_status" AS ENUM('pending', 'building', 'ready', 'failed', 'pruned');--> statement-breakpoint
CREATE TABLE "profile_artifact" (
	"profile_spec_id" bigint PRIMARY KEY NOT NULL,
	"sha256" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"unpacked_bytes" bigint NOT NULL,
	"chunk_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profile_artifact_chunk" (
	"profile_spec_id" bigint NOT NULL,
	"chunk_index" integer NOT NULL,
	"data" "bytea" NOT NULL,
	CONSTRAINT "profile_artifact_chunk_profile_spec_id_chunk_index_pk" PRIMARY KEY("profile_spec_id","chunk_index")
);
--> statement-breakpoint
CREATE TABLE "profile_spec" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "profile_spec_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"hash" text NOT NULL,
	"spec" jsonb NOT NULL,
	"status" "profile_status" DEFAULT 'pending' NOT NULL,
	"build_error" text,
	"active" boolean DEFAULT false NOT NULL,
	"author" text NOT NULL,
	"claimed_by" text,
	"claim_epoch" bigint DEFAULT 0 NOT NULL,
	"claim_expires_at" timestamp with time zone,
	"built_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "profile_spec_id" bigint;--> statement-breakpoint
ALTER TABLE "profile_artifact" ADD CONSTRAINT "profile_artifact_profile_spec_id_profile_spec_id_fk" FOREIGN KEY ("profile_spec_id") REFERENCES "public"."profile_spec"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_artifact_chunk" ADD CONSTRAINT "profile_artifact_chunk_profile_spec_id_profile_artifact_profile_spec_id_fk" FOREIGN KEY ("profile_spec_id") REFERENCES "public"."profile_artifact"("profile_spec_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "profile_spec_one_active" ON "profile_spec" USING btree ("active") WHERE active;--> statement-breakpoint
CREATE INDEX "profile_spec_status" ON "profile_spec" USING btree ("status");--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_profile_spec_id_profile_spec_id_fk" FOREIGN KEY ("profile_spec_id") REFERENCES "public"."profile_spec"("id") ON DELETE no action ON UPDATE no action;