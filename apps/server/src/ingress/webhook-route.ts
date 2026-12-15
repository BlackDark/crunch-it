import { verifyWebhook, type WebhookKeyring } from "@crunch-it/core";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type postgres from "postgres";
import type { Sql } from "../db/client.ts";
import {
  type IngressDecision,
  parseGitlabPayload,
  type Trigger,
} from "./gitlab-event.ts";

export type ScheduledEvent = {
  eventId: number;
  changeRequestId: number;
  trigger: Trigger;
};

export type Scheduler = {
  mergeRequestEventStored(
    tx: postgres.TransactionSql,
    event: ScheduledEvent,
  ): Promise<void>;
};

export const noteEventChannel = "crunch_it_note_event";
const maxBodyBytes = 1024 * 1024;

type WebhookDeps = { sql: Sql; keyring: WebhookKeyring; scheduler: Scheduler };
type BigintId = string;
type ProjectRow = {
  id: BigintId;
  forgeInstanceId: BigintId;
  externalId: BigintId;
  enabled: boolean;
  groupId: BigintId | null;
  botUserId: BigintId | null;
};

type Project = {
  id: number;
  forgeInstanceId: number;
  externalId: number;
  enabled: boolean;
  groupId: number | null;
  botUserId: number | null;
};

const projectColumns = (sql: Sql) => sql`
  p.id, p.forge_instance_id as "forgeInstanceId", p.external_id as "externalId",
  p.enabled, p.group_id as "groupId", c.bot_user_id as "botUserId"`;

const toProject = (row: ProjectRow): Project => ({
  id: Number(row.id),
  forgeInstanceId: Number(row.forgeInstanceId),
  externalId: Number(row.externalId),
  enabled: row.enabled,
  groupId: row.groupId === null ? null : Number(row.groupId),
  botUserId: row.botUserId === null ? null : Number(row.botUserId),
});

async function findProject(sql: Sql, id: number) {
  const [row] = await sql<ProjectRow[]>`
    select ${projectColumns(sql)}
    from project p join forge_credential c on c.id = p.credential_id
    where p.id = ${id}`;
  return row && toProject(row);
}

async function findProjectOnForge(
  sql: Sql,
  forgeInstanceId: number,
  externalId: number,
) {
  const [row] = await sql<ProjectRow[]>`
    select ${projectColumns(sql)}
    from project p join forge_credential c on c.id = p.credential_id
    where p.forge_instance_id = ${forgeInstanceId} and p.external_id = ${externalId}`;
  return row && toProject(row);
}

async function findGroup(sql: Sql, id: number) {
  const [row] = await sql<
    { id: BigintId; forgeInstanceId: BigintId; enabled: boolean }[]
  >`
    select id, forge_instance_id as "forgeInstanceId", enabled
    from forge_group where id = ${id}`;
  return (
    row && {
      id: Number(row.id),
      forgeInstanceId: Number(row.forgeInstanceId),
      enabled: row.enabled,
    }
  );
}

function parseJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return undefined;
  }
}

async function store(
  deps: WebhookDeps,
  projectId: number,
  deliveryId: string,
  payload: unknown,
  decision: Exclude<IngressDecision, { kind: "drop" }>,
) {
  await deps.sql.begin(async (tx) => {
    if (decision.kind === "note") {
      // Deliveries arrive out of order, so a comment only fills a missing title.
      await tx`
        insert into change_request (project_id, iid, title, author_username)
        values (${projectId}, ${decision.iid}, ${decision.title}, ${decision.authorUsername})
        on conflict (project_id, iid) do update set
          title = coalesce(change_request.title, excluded.title),
          author_username = coalesce(excluded.author_username, change_request.author_username)`;
      const [inserted] = await tx<{ id: BigintId }[]>`
        insert into event (project_id, change_request_id, kind, payload, delivery_id)
        select ${projectId}, id, 'note', ${tx.json(payload as postgres.JSONValue)}, ${deliveryId}
        from change_request where project_id = ${projectId} and iid = ${decision.iid}
        on conflict (project_id, delivery_id) do nothing
        returning id`;
      if (inserted) {
        await tx`select pg_notify(${noteEventChannel}, ${inserted.id})`;
      }
      return;
    }

    const fields = decision.fields;
    const [changeRequest] = await tx<{ id: BigintId }[]>`
      insert into change_request
        (project_id, iid, title, author_id, author_username, source_branch, target_branch, head_sha, state, draft, is_fork)
      values (${projectId}, ${decision.iid}, ${fields.title}, ${fields.authorId}, ${fields.authorUsername}, ${fields.sourceBranch},
              ${fields.targetBranch}, ${fields.headSha}, ${fields.state}, ${fields.draft},
              ${fields.isFork})
      on conflict (project_id, iid) do update set
        title = coalesce(excluded.title, change_request.title),
        author_username = coalesce(excluded.author_username, change_request.author_username),
        author_id = excluded.author_id, source_branch = excluded.source_branch,
        target_branch = excluded.target_branch, head_sha = excluded.head_sha,
        state = excluded.state, draft = excluded.draft, is_fork = excluded.is_fork
      returning id`;
    if (!changeRequest || decision.store === null) return;
    const [inserted] = await tx<{ id: BigintId }[]>`
      insert into event
        (project_id, change_request_id, kind, payload, delivery_id, processed_at, outcome)
      values (${projectId}, ${changeRequest.id}, 'merge_request',
              ${tx.json(payload as postgres.JSONValue)}, ${deliveryId}, now(),
              ${decision.store.outcome})
      on conflict (project_id, delivery_id) do nothing
      returning id`;
    if (inserted && decision.store.outcome === "scheduled") {
      await deps.scheduler.mergeRequestEventStored(tx, {
        eventId: Number(inserted.id),
        changeRequestId: Number(changeRequest.id),
        trigger: decision.store.trigger,
      });
    }
  });
}

/**
 * GitLab shows the response body in the hook's Recent events, so whoever set
 * the hook up sees which field is wrong. The token is never compared or logged.
 */
export const secretTokenHint =
  "secret token sent, expected a signing token: put the crunch-it webhook token value into the hook's Signing token field and clear Secret token";

/**
 * Answers for deliveries crunch-it ignores on purpose. They get 200, so GitLab
 * does not count them as failures and disable the hook, and the body says why.
 */
export const ignored = {
  coveredByGroup:
    "ignored: this project gets its events through its group webhook",
  notInGroup:
    "ignored: project not onboarded through this group webhook (yet: onboarding runs every 10 minutes)",
  disabled: "ignored: project disabled",
} as const;

type Delivery = {
  headers: Record<string, string | undefined>;
  body: Uint8Array;
};

/** Parses a verified delivery and stores it for `project`, whose GitLab id it must name. */
async function accept(
  deps: WebhookDeps,
  project: Project,
  delivery: Delivery,
  payload: unknown,
) {
  const parsed = parseGitlabPayload(payload);
  if (!parsed) return { status: 400, text: "unsupported payload" } as const;
  if (parsed.projectExternalId !== project.externalId)
    return { status: 400, text: "payload names another project" } as const;
  const decision = parsed.decide(project.botUserId);
  if (decision.kind !== "drop") {
    const deliveryId = delivery.headers["webhook-id"] ?? "";
    await store(deps, project.id, deliveryId, payload, decision);
  }
  return { status: 200, text: "ok" } as const;
}

function signingProblem(delivery: Delivery) {
  if (
    delivery.headers["webhook-signature"] === undefined &&
    delivery.headers["x-gitlab-token"] !== undefined
  )
    return secretTokenHint;
  return undefined;
}

/** The GitLab project id a payload names, before it is parsed for storing. */
const payloadProjectId = (payload: unknown) => {
  const id = (payload as { project?: { id?: unknown } } | undefined)?.project
    ?.id;
  return typeof id === "number" && Number.isSafeInteger(id) ? id : undefined;
};

const limit = bodyLimit({
  maxSize: maxBodyBytes,
  onError: (c) => c.text("payload too large", 413),
});

export function webhookApp(deps: WebhookDeps) {
  return new Hono()
    .post("/webhooks/groups/:group", limit, async (c) => {
      const groupId = Number(c.req.param("group"));
      const group = Number.isSafeInteger(groupId)
        ? await findGroup(deps.sql, groupId)
        : undefined;
      if (!group) return c.text("unknown group", 404);

      const delivery = {
        headers: c.req.header(),
        body: new Uint8Array(await c.req.arrayBuffer()),
      };
      const hint = signingProblem(delivery);
      if (hint) return c.text(hint, 401);
      const verified = verifyWebhook(
        deps.keyring,
        { forgeInstanceId: group.forgeInstanceId, groupId: group.id },
        delivery,
        new Date(),
      );
      if (!verified.ok) return c.text(verified.error, 401);
      if (!group.enabled) return c.text("group disabled", 404);

      const payload = parseJson(delivery.body);
      const externalId = payloadProjectId(payload);
      if (externalId === undefined) return c.text("unsupported payload", 400);
      const project = await findProjectOnForge(
        deps.sql,
        group.forgeInstanceId,
        externalId,
      );
      if (!project || project.groupId !== group.id)
        return c.text(ignored.notInGroup);
      if (!project.enabled) return c.text(ignored.disabled);
      const answer = await accept(deps, project, delivery, payload);
      return c.text(answer.text, answer.status);
    })
    .post("/webhooks/:project", limit, async (c) => {
      const projectId = Number(c.req.param("project"));
      const project = Number.isSafeInteger(projectId)
        ? await findProject(deps.sql, projectId)
        : undefined;
      if (!project) return c.text("unknown project", 404);

      const delivery = {
        headers: c.req.header(),
        body: new Uint8Array(await c.req.arrayBuffer()),
      };
      const hint = signingProblem(delivery);
      if (hint) return c.text(hint, 401);
      const verified = verifyWebhook(
        deps.keyring,
        { forgeInstanceId: project.forgeInstanceId, projectId: project.id },
        delivery,
        new Date(),
      );
      if (!verified.ok) return c.text(verified.error, 401);
      if (!project.enabled) return c.text("project disabled", 404);
      if (project.groupId !== null) return c.text(ignored.coveredByGroup);

      const answer = await accept(
        deps,
        project,
        delivery,
        parseJson(delivery.body),
      );
      return c.text(answer.text, answer.status);
    });
}
