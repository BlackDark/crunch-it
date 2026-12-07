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

export const changeRequest = pgTable(
  "change_request",
  {
    id: id(),
    projectId: bigint("project_id", { mode: "number" })
      .notNull()
      .references(() => project.id),
    iid: bigint("iid", { mode: "number" }).notNull(),
    authorId: bigint("author_id", { mode: "number" }),
    sourceBranch: text("source_branch"),
    targetBranch: text("target_branch"),
    headSha: text("head_sha"),
    state: text("state"),
    draft: boolean("draft"),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.projectId, table.iid)],
);

export const eventKind = pgEnum("event_kind", ["merge_request", "note"]);
export const eventOutcome = pgEnum("event_outcome", [
  "ignored",
  "scheduled",
  "refused",
  "command",
  "failed",
]);

export const event = pgTable(
  "event",
  {
    id: id(),
    projectId: bigint("project_id", { mode: "number" })
      .notNull()
      .references(() => project.id),
    changeRequestId: bigint("change_request_id", { mode: "number" })
      .notNull()
      .references(() => changeRequest.id),
    kind: eventKind("kind").notNull(),
    payload: jsonb("payload").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deliveryId: text("delivery_id").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    outcome: eventOutcome("outcome"),
    claimedBy: text("claimed_by"),
    claimExpiresAt: timestamp("claim_expires_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    notBefore: timestamp("not_before", { withTimezone: true }),
  },
  (table) => [unique().on(table.projectId, table.deliveryId)],
);
