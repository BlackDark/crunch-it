CREATE INDEX "run_change_request" ON "run" USING btree ("change_request_id");--> statement-breakpoint
CREATE INDEX "run_created_at" ON "run" USING btree ("created_at");