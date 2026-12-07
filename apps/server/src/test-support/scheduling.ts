import { readFile } from "node:fs/promises";
import { deriveSigningToken, signWebhook } from "@crunch-it/core";
import postgres from "postgres";
import { expect } from "vitest";
import { migrateDatabase } from "../db/migrate.ts";
import { webhookApp } from "../ingress/webhook-route.ts";
import {
  createScheduler,
  type RunRequest,
  type SchedulerTiming,
} from "../scheduling/scheduler.ts";
import {
  type ClaimedRun,
  completeRun,
  type RunExecution,
  rowLiveState,
  startWorker,
  type WorkerDeps,
  type WorkerTiming,
} from "../scheduling/worker.ts";
import { createTestDatabase } from "./database.ts";
import { seedProject } from "./project.ts";

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

const cleanups: (() => Promise<void>)[] = [];

export function deferCleanup(cleanup: () => Promise<void>) {
  cleanups.push(cleanup);
}

export async function runCleanups() {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

export const schedulerTiming: SchedulerTiming = {
  windowMs: { push: 300, reply: 100, command: 0 },
  maxWaitMs: 1500,
};
export const workerTiming: WorkerTiming = {
  leaseMs: 2000,
  heartbeatMs: 300,
  marginMs: 800,
  pollMs: 50,
};

type Execution = ClaimedRun & { owner: string; start: number; end: number };

export async function harness() {
  const databaseUrl = await createTestDatabase();
  const migrated = await migrateDatabase(databaseUrl);
  if (!migrated.ok) throw new Error(migrated.error);
  const sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
  cleanups.push(() => sql.end());
  const { forgeInstanceId, projectId } = await seedProject(sql, {});
  const scheduler = createScheduler(schedulerTiming);
  const executions: Execution[] = [];
  let deliveries = 0;

  async function changeRequest(
    fields: { draft?: boolean; isFork?: boolean; paused?: boolean } = {},
  ) {
    const [row] = await sql<{ id: string }[]>`
      insert into change_request
        (project_id, iid, author_id, source_branch, target_branch, head_sha, state, draft, is_fork, paused)
      values (${projectId}, ${Math.floor(Math.random() * 1e9)}, 18, 'feature', 'main', 'sha-0',
              'opened', ${fields.draft ?? false}, ${fields.isFork ?? false}, ${fields.paused ?? false})
      returning id`;
    return Number(row?.id);
  }

  async function push(changeRequestId: number, headSha: string) {
    await sql.begin(async (tx) => {
      await tx`update change_request set head_sha = ${headSha} where id = ${changeRequestId}`;
      const [event] = await tx<{ id: string }[]>`
        insert into event (project_id, change_request_id, kind, payload, delivery_id, processed_at, outcome)
        values (${projectId}, ${changeRequestId}, 'merge_request', '{}', ${`msg_${++deliveries}`}, now(), 'scheduled')
        returning id`;
      await scheduler.mergeRequestEventStored(tx, {
        eventId: Number(event?.id),
        changeRequestId,
        trigger: "review",
      });
    });
  }

  async function schedule(
    request: Omit<RunRequest, "changeRequestId">,
    changeRequestId: number,
  ) {
    await sql.begin((tx) =>
      scheduler.scheduleRun(tx, { changeRequestId, ...request }),
    );
  }

  async function runs(changeRequestId: number) {
    return sql<{ kind: string; state: string; stopReason: string | null }[]>`
      select kind, state, stop_reason as "stopReason" from run
      where change_request_id = ${changeRequestId} order by id`;
  }

  async function deliver(
    fixture: string,
    edit: (attributes: Record<string, unknown>) => void,
  ) {
    const payload: { object_attributes: Record<string, unknown> } = JSON.parse(
      await readFile(
        new URL(`./gitlab/fixtures/${fixture}.json`, import.meta.url),
        "utf8",
      ),
    );
    edit(payload.object_attributes);
    const body = JSON.stringify(payload);
    const key = { secret: "a-master-secret-of-at-least-32-chars", version: 1 };
    const app = webhookApp({ sql, keyring: { current: key }, scheduler });
    const id = `msg_${++deliveries}`;
    const timestamp = Math.floor(Date.now() / 1000);
    const token = deriveSigningToken(key, { forgeInstanceId, projectId });
    const response = await app.request(`/webhooks/${projectId}`, {
      method: "POST",
      headers: {
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signWebhook(token, { id, timestamp, body }),
      },
      body,
    });
    expect(response.status).toBe(200);
    const [row] = await sql<{ id: string }[]>`
      select id from change_request where project_id = ${projectId} and iid = ${Number(payload.object_attributes.iid)}`;
    return Number(row?.id);
  }

  function worker(
    owner: string,
    execute: RunExecution = async () => ({ state: "completed" }),
    connection: postgres.Sql = sql,
    deps: Partial<WorkerDeps> = {},
  ) {
    const recorded =
      (body: RunExecution): RunExecution =>
      async (run, ...rest) => {
        const start = Date.now();
        try {
          return await body(run, ...rest);
        } finally {
          executions.push({ ...run, owner, start, end: Date.now() });
        }
      };
    const started = startWorker({
      sql: connection,
      owner,
      readLiveState: rowLiveState(connection),
      timing: workerTiming,
      ...deps,
      execute: recorded(execute),
      cleanup: recorded(deps.cleanup ?? completeRun),
    });
    cleanups.push(() => started.stop());
    return started;
  }

  return {
    databaseUrl,
    sql,
    scheduler,
    executions,
    changeRequest,
    push,
    deliver,
    schedule,
    runs,
    worker,
  };
}
