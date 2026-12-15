CREATE TABLE "forge_group" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "forge_group_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"forge_instance_id" bigint NOT NULL,
	"external_id" bigint NOT NULL,
	"path" text NOT NULL,
	"signing_key_version" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forge_group_forge_instance_id_external_id_unique" UNIQUE("forge_instance_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "group_id" bigint;--> statement-breakpoint
ALTER TABLE "forge_group" ADD CONSTRAINT "forge_group_forge_instance_id_forge_instance_id_fk" FOREIGN KEY ("forge_instance_id") REFERENCES "public"."forge_instance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_group_id_forge_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."forge_group"("id") ON DELETE no action ON UPDATE no action;