import {
  bigint,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const forgeKind = pgEnum("forge_kind", ["gitlab", "github", "gitea"]);

export const forgeInstance = pgTable("forge_instance", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  kind: forgeKind("kind").notNull(),
  baseUrl: text("base_url").notNull().unique(),
  version: text("version"),
  metadata: jsonb("metadata"),
  detectedAt: timestamp("detected_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
