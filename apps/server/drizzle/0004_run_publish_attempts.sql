ALTER TABLE "run" ADD COLUMN "publish_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "max_publish_attempts" integer DEFAULT 5 NOT NULL;