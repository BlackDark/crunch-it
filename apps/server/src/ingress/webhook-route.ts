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
  botUserId: BigintId | null;
};

async function findProject(sql: Sql, id: number) {
  const [row] = await sql<ProjectRow[]>`
    select p.id, p.forge_instance_id as "forgeInstanceId",
           p.external_id as "externalId", p.enabled,
           c.bot_user_id as "botUserId"
    from project p join forge_credential c on c.id = p.credential_id
    where p.id = ${id}`;
  return (
    row && {
      id: Number(row.id),
      forgeInstanceId: Number(row.forgeInstanceId),
      externalId: Number(row.externalId),
      enabled: row.enabled,
      botUserId: row.botUserId === null ? null : Number(row.botUserId),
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

export function webhookApp(deps: WebhookDeps) {
  return new Hono().post(
    "/webhooks/:project",
    bodyLimit({
      maxSize: maxBodyBytes,
      onError: (c) => c.text("payload too large", 413),
    }),
    async (c) => {
      const projectId = Number(c.req.param("project"));
      const project = Number.isSafeInteger(projectId)
        ? await findProject(deps.sql, projectId)
        : undefined;
      if (!project) return c.text("unknown project", 404);

      const body = new Uint8Array(await c.req.arrayBuffer());
      if (
        c.req.header("webhook-signature") === undefined &&
        c.req.header("x-gitlab-token") !== undefined
      )
        return c.text(secretTokenHint, 401);
      const verified = verifyWebhook(
        deps.keyring,
        { forgeInstanceId: project.forgeInstanceId, projectId: project.id },
        { headers: c.req.header(), body },
        new Date(),
      );
      if (!verified.ok) return c.text(verified.error, 401);
      if (!project.enabled) return c.text("project disabled", 404);

      const payload = parseJson(body);
      const parsed = parseGitlabPayload(payload);
      if (!parsed) return c.text("unsupported payload", 400);
      if (parsed.projectExternalId !== project.externalId) {
        return c.text("payload names another project", 400);
      }

      const decision = parsed.decide(project.botUserId);
      if (decision.kind !== "drop") {
        const deliveryId = c.req.header("webhook-id") ?? "";
        await store(deps, project.id, deliveryId, payload, decision);
      }
      return c.text("ok");
    },
  );
}
