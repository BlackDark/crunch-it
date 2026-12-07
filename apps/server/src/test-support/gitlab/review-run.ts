import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noteMarker, type Price, statusMarker } from "@crunch-it/core";
import postgres from "postgres";
import { expect, onTestFinished } from "vitest";
import { migrateDatabase } from "../../db/migrate.ts";
import { noProfile, type RoleModels } from "../../engine/execution.ts";
import {
  type Scenario,
  startScenarioModel,
} from "../../engine/scenario-model.ts";
import type { GitlabNote } from "../../forge/gitlab.ts";
import { gitlabLiveState } from "../../publishing/forge-context.ts";
import { reviewExecution } from "../../publishing/review-execution.ts";
import { createRepoCache } from "../../repo-cache/repo-cache.ts";
import { createScheduler } from "../../scheduling/scheduler.ts";
import { startWorker } from "../../scheduling/worker.ts";
import { createTestDatabase } from "../database.ts";
import {
  type AccessToken,
  accessLevel,
  type GitlabAdmin,
  type TestProject,
  uniqueName,
} from "./fixture.ts";

export type ReviewSetup = {
  gitlab: GitlabAdmin;
  project: TestProject;
  bot: AccessToken;
  iid: number;
  branch: string;
  sql: postgres.Sql;
  changeRequestId: number;
};

const lines = (count: number, prefix: string) =>
  `${Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`).join("\n")}\n`;

/** A project with one merge request that changes `src/app.ts`, and its rows. */
export async function setUpReview(gitlab: GitlabAdmin): Promise<ReviewSetup> {
  const group = await gitlab.createGroup(uniqueName("crunch-it-review"));
  const project = await gitlab.createProject(group.id, uniqueName("app"));
  const commit = (branch: string, action: string, content: string) =>
    gitlab.api("POST", `projects/${project.id}/repository/commits`, {
      branch,
      ...(branch !== project.defaultBranch && {
        start_branch: project.defaultBranch,
      }),
      commit_message: action,
      actions: [{ action, file_path: "src/app.ts", content }],
    });
  await commit(project.defaultBranch, "create", lines(30, "line"));
  const branch = uniqueName("change");
  await commit(branch, "update", lines(30, "changed"));
  const mr = await gitlab.api<{ iid: number }>(
    "POST",
    `projects/${project.id}/merge_requests`,
    {
      source_branch: branch,
      target_branch: project.defaultBranch,
      title: "Change app",
    },
  );
  const bot = await gitlab.createProjectAccessToken(
    project.id,
    accessLevel.developer,
  );

  const databaseUrl = await createTestDatabase();
  const migrated = await migrateDatabase(databaseUrl);
  if (!migrated.ok) throw new Error(migrated.error);
  const sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
  onTestFinished(() => sql.end());
  const [forge] = await sql<{ id: string }[]>`
    insert into forge_instance (kind, base_url, version, metadata)
    values ('gitlab', ${gitlab.baseUrl}, '19.6.2',
      ${sql.json({ version: "19.6.2", enterprise: false, plan: "free" })})
    returning id`;
  const [credential] = await sql<{ id: string }[]>`
    insert into forge_credential (forge_instance_id, name, secret_ref, bot_user_id, bot_username)
    values (${forge?.id ?? 0}, 'bot', 'BOT_TOKEN', ${bot.userId}, ${bot.username})
    returning id`;
  const [projectRow] = await sql<{ id: string }[]>`
    insert into project (forge_instance_id, credential_id, external_id, path,
      default_branch, register_webhook, signing_key_version)
    values (${forge?.id ?? 0}, ${credential?.id ?? 0}, ${project.id},
      ${project.path}, ${project.defaultBranch}, false, 1)
    returning id`;
  const [changeRequest] = await sql<{ id: string }[]>`
    insert into change_request (project_id, iid, target_branch, state, draft)
    values (${projectRow?.id ?? 0}, ${mr.iid}, ${project.defaultBranch}, 'opened', false)
    returning id`;
  return {
    gitlab,
    project,
    bot,
    iid: mr.iid,
    branch,
    sql,
    changeRequestId: Number(changeRequest?.id),
  };
}

export type RunWorkerOptions = {
  scenario: Scenario;
  prices?: Record<string, Price>;
  /** Replaces the scenario model's roles. */
  models?: (scenario: RoleModels) => RoleModels;
};

/** Starts a worker that reviews with a scenario model; returns its stop. */
export async function startReviewWorker(
  setup: ReviewSetup,
  options: RunWorkerOptions,
) {
  const model = await startScenarioModel(options.scenario);
  onTestFinished(model.close);
  const root = await mkdtemp(join(tmpdir(), "crunch-it-review-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const forge = { env: { BOT_TOKEN: setup.bot.token } };
  const models = { ...model.models, fallback: model.fallback };
  const execution = reviewExecution({
    sql: setup.sql,
    repoCache: createRepoCache({
      cacheDir: join(root, "cache"),
      runDir: join(root, "runs"),
      maxAgeMs: 60_000,
      maxSizeBytes: 1 << 30,
    }),
    forge,
    host: {
      forges: [],
      allowedContextRefs: [],
      webAllowed: false,
      webTools: [],
      prompts: {},
    },
    mode: "development",
    models: options.models?.(models) ?? models,
    prices: options.prices,
    env: model.env,
    caps: {
      review: { maxTurns: 10, maxTokens: 100_000 },
      reply: { maxTurns: 10, maxTokens: 100_000 },
    },
    profiles: noProfile,
    simulated: true,
    diffRefsRetryMs: 200,
  });
  if (!execution.ok) throw new Error(execution.error);
  const worker = startWorker({
    sql: setup.sql,
    owner: "w1",
    readLiveState: gitlabLiveState(setup.sql, forge),
    execute: execution.value,
    timing: { leaseMs: 10_000, heartbeatMs: 1000, marginMs: 3000, pollMs: 100 },
  });
  onTestFinished(() => worker.stop());
  return () => worker.stop();
}

/** Pushes a new version of `src/app.ts`, so the next Review has something to review. */
export async function pushChange(setup: ReviewSetup, prefix: string) {
  const mergeRequest = `projects/${setup.project.id}/merge_requests/${setup.iid}`;
  const head = async () =>
    (await setup.gitlab.api<{ sha: string }>("GET", mergeRequest)).sha;
  const before = await head();
  await setup.gitlab.api(
    "POST",
    `projects/${setup.project.id}/repository/commits`,
    {
      branch: setup.branch,
      commit_message: "push",
      actions: [
        {
          action: "update",
          file_path: "src/app.ts",
          content: lines(30, prefix),
        },
      ],
    },
  );
  await expect.poll(head, { timeout: 30_000, interval: 250 }).not.toBe(before);
}

type RunRow = { id: string; state: string; attempt: number };

/** Schedules a review Run and waits until it ends, skipping retry delays. */
export async function runReview(setup: ReviewSetup): Promise<RunRow> {
  await setup.sql.begin((tx) =>
    createScheduler().scheduleRun(tx, {
      changeRequestId: setup.changeRequestId,
      kind: "review",
      window: "command",
      explicit: true,
    }),
  );
  let row: RunRow | undefined;
  await expect
    .poll(
      async () => {
        [row] = await setup.sql<RunRow[]>`
          select id, state, attempt from run
          where change_request_id = ${setup.changeRequestId}
          order by id desc limit 1`;
        if (row?.state === "retry_wait")
          await setup.sql`update run set not_before = now() where id = ${row.id}`;
        return row?.state;
      },
      { timeout: 120_000, interval: 250 },
    )
    .not.toMatch(/^(queued|running|publishing|retry_wait)$/);
  if (!row) throw new Error("no Run");
  return row;
}

export async function statusNotes(setup: ReviewSetup) {
  const notes = await setup.gitlab.api<GitlabNote[]>(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/notes?per_page=100`,
  );
  return notes.filter(
    (n) =>
      n.author.id === setup.bot.userId && noteMarker(n.body) === statusMarker,
  );
}

export async function reviewerStates(setup: ReviewSetup) {
  const reviewers = await setup.gitlab.api<
    { user: { id: number }; state: string }[]
  >(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/reviewers`,
  );
  return reviewers.map((r) => ({ userId: r.user.id, state: r.state }));
}
