ALTER TABLE "change_request" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "model_call" ADD COLUMN "fallback" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "model_call" SET "fallback" = true WHERE "role" = 'fallback';--> statement-breakpoint
UPDATE "change_request" AS cr SET "title" = latest.title
FROM (
  SELECT DISTINCT ON (e.change_request_id) e.change_request_id, t.title
  FROM "event" e
  CROSS JOIN LATERAL (
    SELECT CASE e.kind
      WHEN 'merge_request' THEN e.payload->'object_attributes'->>'title'
      ELSE e.payload->'merge_request'->>'title'
    END AS title
  ) t
  WHERE t.title IS NOT NULL
  ORDER BY e.change_request_id, e.id DESC
) latest
WHERE latest.change_request_id = cr.id;
