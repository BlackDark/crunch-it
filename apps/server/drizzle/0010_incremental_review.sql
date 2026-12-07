ALTER TABLE "change_request" ADD COLUMN "last_reviewed_sha" text;--> statement-breakpoint
ALTER TABLE "change_request" ADD COLUMN "last_reviewed_target_branch" text;--> statement-breakpoint
ALTER TABLE "finding" ADD COLUMN "fingerprint" text;--> statement-breakpoint
ALTER TABLE "finding" ADD COLUMN "hunk_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "finding_unique_fingerprint" ON "finding" USING btree ("change_request_id","fingerprint") WHERE state in ('open', 'dismissed');