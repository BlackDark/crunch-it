import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

export const forgeKind = pgEnum("forge_kind", ["gitlab", "github", "gitea"]);

const id = () =>
  bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity();
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const forgeInstance = pgTable("forge_instance", {
  id: id(),
  kind: forgeKind("kind").notNull(),
  baseUrl: text("base_url").notNull().unique(),
  version: text("version"),
  metadata: jsonb("metadata"),
  detectedAt: timestamp("detected_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const forgeCredential = pgTable(
  "forge_credential",
  {
    id: id(),
    forgeInstanceId: bigint("forge_instance_id", { mode: "number" })
      .notNull()
      .references(() => forgeInstance.id),
    name: text("name").notNull(),
    secretRef: text("secret_ref").notNull(),
    botUserId: bigint("bot_user_id", { mode: "number" }),
    botUsername: text("bot_username"),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.forgeInstanceId, table.name)],
);

export const project = pgTable(
  "project",
  {
    id: id(),
    forgeInstanceId: bigint("forge_instance_id", { mode: "number" })
      .notNull()
      .references(() => forgeInstance.id),
    credentialId: bigint("credential_id", { mode: "number" })
      .notNull()
      .references(() => forgeCredential.id),
    externalId: bigint("external_id", { mode: "number" }).notNull(),
    path: text("path").notNull(),
    defaultBranch: text("default_branch"),
    registerWebhook: boolean("register_webhook").notNull(),
    webhookId: bigint("webhook_id", { mode: "number" }),
    signingKeyVersion: integer("signing_key_version"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.forgeInstanceId, table.externalId)],
);
