ALTER TABLE "change_request" ADD COLUMN "author_username" text;--> statement-breakpoint
UPDATE "change_request" AS cr SET "author_username" = latest.username
FROM (
  SELECT DISTINCT ON (e.change_request_id) e.change_request_id,
    e.payload->'user'->>'username' AS username
  FROM "event" e
  WHERE e.payload->'user'->>'username' IS NOT NULL
    AND e.payload->'user'->>'id' = CASE e.kind
      WHEN 'merge_request' THEN e.payload->'object_attributes'->>'author_id'
      ELSE e.payload->'merge_request'->>'author_id'
    END
  ORDER BY e.change_request_id, e.id DESC
) latest
WHERE latest.change_request_id = cr.id;
