CREATE TYPE "public"."forge_kind" AS ENUM('gitlab', 'github', 'gitea');--> statement-breakpoint
CREATE TABLE "forge_instance" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "forge_instance_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" "forge_kind" NOT NULL,
	"base_url" text NOT NULL,
	"version" text,
	"metadata" jsonb,
	"detected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forge_instance_base_url_unique" UNIQUE("base_url")
);
