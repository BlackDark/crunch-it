import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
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

/** A group in the allow-list that sends events through one group webhook. */
export const forgeGroup = pgTable(
  "forge_group",
  {
    id: id(),
    forgeInstanceId: bigint("forge_instance_id", { mode: "number" })
      .notNull()
      .references(() => forgeInstance.id),
    externalId: bigint("external_id", { mode: "number" }).notNull(),
    path: text("path").notNull(),
    signingKeyVersion: integer("signing_key_version"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.forgeInstanceId, table.externalId)],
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
    /** Set when the Project's events come through this group's webhook instead of its own. */
    groupId: bigint("group_id", { mode: "number" }).references(
      () => forgeGroup.id,
    ),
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
    isFork: boolean("is_fork"),
    /** Kept current from merge request webhooks; a comment webhook fills it only while it is null. */
    title: text("title"),
    /** Who opened it, kept whatever `showAuthors` says; null until a delivery by the author or a Run tells. */
    authorUsername: text("author_username"),
    paused: boolean("paused").notNull().default(false),
    /** The username that paused the Change Request, shown in the Status Comment. */
    pausedBy: text("paused_by"),
    statusCommentId: bigint("status_comment_id", { mode: "number" }),
    lastReviewedSha: text("last_reviewed_sha"),
    lastReviewedTargetBranch: text("last_reviewed_target_branch"),
    reviewerState: text("reviewer_state"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    leaseHeartbeatAt: timestamp("lease_heartbeat_at", { withTimezone: true }),
    leaseEpoch: bigint("lease_epoch", { mode: "number" }).notNull().default(0),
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
    /** The answer to an accepted command, stored before it is posted so a retry posts the same text. */
    reply: text("reply"),
  },
  (table) => [
    unique().on(table.projectId, table.deliveryId),
    index("event_unprocessed_note")
      .on(table.changeRequestId, table.id)
      .where(sql`kind = 'note' and processed_at is null`),
  ],
);

export const runKind = pgEnum("run_kind", [
  "review",
  "full_review",
  "reply",
  "cleanup",
]);
export const runState = pgEnum("run_state", [
  "queued",
  "retry_wait",
  "running",
  "publishing",
  "completed",
  "skipped",
  "cancelled",
  "superseded",
  "failed",
  "budget_exceeded",
]);

export const run = pgTable(
  "run",
  {
    id: id(),
    changeRequestId: bigint("change_request_id", { mode: "number" })
      .notNull()
      .references(() => changeRequest.id),
    kind: runKind("kind").notNull(),
    /** The Project's path when the Run was created; it stays when the Project moves. */
    projectPath: text("project_path").notNull(),
    kindClass: text("kind_class")
      .notNull()
      .generatedAlwaysAs(
        sql`case when kind in ('review', 'full_review') then 'review' when kind = 'reply' then 'reply' else 'cleanup' end`,
      ),
    explicit: boolean("explicit").notNull().default(false),
    authorisedHeadSha: text("authorised_head_sha"),
    overrides: jsonb("overrides").notNull().default({}),
    state: runState("state").notNull().default("queued"),
    attempt: integer("attempt").notNull().default(1),
    maxAttempts: integer("max_attempts").notNull().default(3),
    publishAttempts: integer("publish_attempts").notNull().default(0),
    maxPublishAttempts: integer("max_publish_attempts").notNull().default(5),
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    maxWaitAt: timestamp("max_wait_at", { withTimezone: true }).notNull(),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    baseSha: text("base_sha"),
    headSha: text("head_sha"),
    plan: jsonb("plan"),
    bulkPublishedAt: timestamp("bulk_published_at", { withTimezone: true }),
    configHash: text("config_hash"),
    profileSpecId: bigint("profile_spec_id", { mode: "number" }).references(
      (): AnyPgColumn => profileSpec.id,
    ),
    stopReason: text("stop_reason"),
    error: text("error"),
    /** A Maintainer marked this Run that needs attention as handled. */
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: text("acknowledged_by"),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("run_one_queued_per_kind_class")
      .on(table.changeRequestId, table.kindClass)
      .where(sql`state = 'queued'`),
    uniqueIndex("run_one_active_per_change_request")
      .on(table.changeRequestId)
      .where(sql`state in ('running', 'publishing')`),
    index("run_due").on(table.state, table.notBefore),
    // The Runs page looks up other Runs of a Change Request on every refresh.
    index("run_change_request").on(table.changeRequestId),
    // Usage, Change Requests and the Runs page select Runs by creation time.
    index("run_created_at").on(table.createdAt),
  ],
);

export const triggerKind = pgEnum("trigger_kind", [
  "question",
  "thread_reply",
  "command",
]);

export const runTrigger = pgTable(
  "run_trigger",
  {
    id: id(),
    runId: bigint("run_id", { mode: "number" })
      .notNull()
      .references(() => run.id),
    eventId: bigint("event_id", { mode: "number" })
      .notNull()
      .unique()
      .references(() => event.id),
    discussionId: text("discussion_id").notNull(),
    noteId: bigint("note_id", { mode: "number" }).notNull(),
    kind: triggerKind("kind").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("run_trigger_run").on(table.runId)],
);

export const findingState = pgEnum("finding_state", [
  "pending",
  "open",
  "fixed",
  "dismissed",
  "retired",
]);

export const finding = pgTable(
  "finding",
  {
    id: id(),
    changeRequestId: bigint("change_request_id", { mode: "number" })
      .notNull()
      .references(() => changeRequest.id),
    firstRunId: bigint("first_run_id", { mode: "number" })
      .notNull()
      .references(() => run.id),
    replacesFindingId: bigint("replaces_finding_id", {
      mode: "number",
    }).references((): AnyPgColumn => finding.id),
    severity: text("severity").notNull(),
    title: text("title"),
    category: text("category").notNull(),
    message: text("message").notNull(),
    suggestion: text("suggestion"),
    path: text("path").notNull(),
    startLine: integer("start_line").notNull(),
    endLine: integer("end_line").notNull(),
    side: text("side").notNull(),
    fingerprint: text("fingerprint"),
    hunkHash: text("hunk_hash"),
    state: findingState("state").notNull().default("pending"),
    lastSeenHeadSha: text("last_seen_head_sha"),
    discussionId: text("discussion_id"),
    noteId: bigint("note_id", { mode: "number" }),
    /** The Forge user who resolved the thread, while the Finding is dismissed. */
    dismissedBy: bigint("dismissed_by", { mode: "number" }),
    /** When a review Run offered the dismissed Finding for a Learning proposal. */
    learningOfferedAt: timestamp("learning_offered_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index("finding_change_request").on(table.changeRequestId),
    index("finding_first_run").on(table.firstRunId),
    uniqueIndex("finding_unique_fingerprint")
      .on(table.changeRequestId, table.fingerprint)
      .where(sql`state in ('open', 'dismissed')`),
  ],
);

export const modelCall = pgTable(
  "model_call",
  {
    id: id(),
    runId: bigint("run_id", { mode: "number" })
      .notNull()
      .references(() => run.id),
    /** The engine's role, `review` or `summary`; rows from before `fallback` existed may hold `fallback`. */
    role: text("role").notNull(),
    /** The fallback model answered this call, on a Run's last attempt. */
    fallback: boolean("fallback").notNull().default(false),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    cachedTokens: integer("cached_tokens").notNull(),
    cacheWriteTokens: integer("cache_write_tokens").notNull(),
    cost: numeric("cost", { precision: 20, scale: 10 }),
    createdAt: createdAt(),
  },
  (table) => [
    index("model_call_run").on(table.runId),
    // Daily and monthly spend caps sum the calls since a point in time.
    index("model_call_created_at").on(table.createdAt),
  ],
);

export const learningScope = pgEnum("learning_scope", ["project", "group"]);
export const learningState = pgEnum("learning_state", [
  "pending",
  "active",
  "disabled",
  "expired",
]);
export const learningSource = pgEnum("learning_source", [
  "command",
  "finding",
  "cli",
  "web",
]);

export const learningResetId = pgSequence("learning_reset_id");

export const learning = pgTable(
  "learning",
  {
    id: id(),
    forgeInstanceId: bigint("forge_instance_id", { mode: "number" })
      .notNull()
      .references(() => forgeInstance.id),
    scope: learningScope("scope").notNull(),
    projectId: bigint("project_id", { mode: "number" }).references(
      () => project.id,
    ),
    /** A group Learning follows the group's current path on its Forge. */
    groupPath: text("group_path"),
    text: text("text").notNull(),
    state: learningState("state").notNull(),
    stateBeforeReset: learningState("state_before_reset"),
    source: learningSource("source").notNull(),
    sourceEventId: bigint("source_event_id", { mode: "number" })
      .unique()
      .references(() => event.id),
    sourceFindingId: bigint("source_finding_id", { mode: "number" })
      .unique()
      .references(() => finding.id),
    author: text("author").notNull(),
    confirmedBy: text("confirmed_by"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    lastAppliedAt: timestamp("last_applied_at", { withTimezone: true }),
    resetId: bigint("reset_id", { mode: "number" }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "learning_scope_target",
      sql`(scope = 'project' and project_id is not null and group_path is null) or (scope = 'group' and project_id is null and group_path is not null)`,
    ),
    index("learning_project").on(table.projectId, table.state),
    index("learning_group").on(table.forgeInstanceId, table.state),
  ],
);

export const profileStatus = pgEnum("profile_status", [
  "pending",
  "building",
  "ready",
  "failed",
  "pruned",
]);

export const profileSpec = pgTable(
  "profile_spec",
  {
    id: id(),
    hash: text("hash").notNull(),
    spec: jsonb("spec").notNull(),
    status: profileStatus("status").notNull().default("pending"),
    buildError: text("build_error"),
    active: boolean("active").notNull().default(false),
    author: text("author").notNull(),
    claimedBy: text("claimed_by"),
    claimEpoch: bigint("claim_epoch", { mode: "number" }).notNull().default(0),
    claimExpiresAt: timestamp("claim_expires_at", { withTimezone: true }),
    builtAt: timestamp("built_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("profile_spec_one_active").on(table.active).where(sql`active`),
    index("profile_spec_status").on(table.status),
  ],
);

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const profileArtifact = pgTable("profile_artifact", {
  profileSpecId: bigint("profile_spec_id", { mode: "number" })
    .primaryKey()
    .references(() => profileSpec.id, { onDelete: "cascade" }),
  sha256: text("sha256").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  unpackedBytes: bigint("unpacked_bytes", { mode: "number" }).notNull(),
  chunkCount: integer("chunk_count").notNull(),
  createdAt: createdAt(),
});

export const profileArtifactChunk = pgTable(
  "profile_artifact_chunk",
  {
    profileSpecId: bigint("profile_spec_id", { mode: "number" })
      .notNull()
      .references(() => profileArtifact.profileSpecId, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    data: bytea("data").notNull(),
  },
  (table) => [primaryKey({ columns: [table.profileSpecId, table.chunkIndex] })],
);

/*
 * Web sign-in. Better Auth owns these four tables and their columns; a user
 * signs in through one Forge, so each user has one account.
 */
const authTimestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const authUser = pgTable("auth_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** Synthetic and unique per Forge account; Forges may hide the real one. */
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  username: text("username").notNull(),
  /** When every Project in `web_project_access` was last read from the Forge. */
  accessCheckedAt: timestamp("access_checked_at", { withTimezone: true }),
  /** Counts the reads of the user's Projects begun, across replicas. */
  accessReadsBegun: bigint("access_reads_begun", { mode: "number" })
    .notNull()
    .default(0),
  /** The number of the last read stored; an older read finishing later is dropped. */
  accessReadStored: bigint("access_read_stored", { mode: "number" })
    .notNull()
    .default(0),
  ...authTimestamps(),
});

export const authSession = pgTable(
  "auth_session",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    ...authTimestamps(),
  },
  (table) => [index("auth_session_user").on(table.userId)],
);

export const authAccount = pgTable(
  "auth_account",
  {
    id: text("id").primaryKey(),
    /** The user's id on the Forge. */
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }),
    scope: text("scope"),
    password: text("password"),
    ...authTimestamps(),
  },
  (table) => [
    unique().on(table.providerId, table.accountId),
    index("auth_account_user").on(table.userId),
  ],
);

export const authVerification = pgTable(
  "auth_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...authTimestamps(),
  },
  (table) => [index("auth_verification_identifier").on(table.identifier)],
);

export const authRateLimit = pgTable("auth_rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/** The Projects a web user may see, with their role, as the Bot User read it. */
export const webProjectAccess = pgTable(
  "web_project_access",
  {
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    projectId: bigint("project_id", { mode: "number" })
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    accessLevel: integer("access_level").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.projectId] })],
);
