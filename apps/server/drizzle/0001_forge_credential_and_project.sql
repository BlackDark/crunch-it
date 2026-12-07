CREATE TABLE "forge_credential" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "forge_credential_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"forge_instance_id" bigint NOT NULL,
	"name" text NOT NULL,
	"secret_ref" text NOT NULL,
	"bot_user_id" bigint,
	"bot_username" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forge_credential_forge_instance_id_name_unique" UNIQUE("forge_instance_id","name")
);
--> statement-breakpoint
CREATE TABLE "project" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "project_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"forge_instance_id" bigint NOT NULL,
	"credential_id" bigint NOT NULL,
	"external_id" bigint NOT NULL,
	"path" text NOT NULL,
	"default_branch" text,
	"register_webhook" boolean NOT NULL,
	"webhook_id" bigint,
	"signing_key_version" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_forge_instance_id_external_id_unique" UNIQUE("forge_instance_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "forge_credential" ADD CONSTRAINT "forge_credential_forge_instance_id_forge_instance_id_fk" FOREIGN KEY ("forge_instance_id") REFERENCES "public"."forge_instance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_forge_instance_id_forge_instance_id_fk" FOREIGN KEY ("forge_instance_id") REFERENCES "public"."forge_instance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_credential_id_forge_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."forge_credential"("id") ON DELETE no action ON UPDATE no action;