ALTER TABLE "run" ADD COLUMN "project_path" text;--> statement-breakpoint
UPDATE "run" SET "project_path" = "project"."path" FROM "change_request", "project" WHERE "change_request"."id" = "run"."change_request_id" AND "project"."id" = "change_request"."project_id";--> statement-breakpoint
ALTER TABLE "run" ALTER COLUMN "project_path" SET NOT NULL;
