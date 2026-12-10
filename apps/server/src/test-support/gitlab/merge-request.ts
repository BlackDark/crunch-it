import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  defaultBudgets,
  defaultLearningCaps,
  type Finding,
  noteMarker,
  type Price,
  statusMarker,
} from "@crunch-it/core";
import postgres from "postgres";
import { expect, onTestFinished } from "vitest";
import type { RunConfigHost } from "../../config/run-config.ts";
import { noProfile, type RoleModels } from "../../engine/execution.ts";
import {
  type Scenario,
  startScenarioModel,
} from "../../engine/scenario-model.ts";
import {
  type GitlabDiff,
  type GitlabDiscussion,
  type GitlabNote,
  gitlabClient,
} from "../../forge/gitlab.ts";
import { gitlabLiveState } from "../../publishing/forge-context.ts";
import { reviewExecution } from "../../publishing/review-execution.ts";
import { cleanupExecution, runNotices } from "../../publishing/run-notices.ts";
import { createRepoCache } from "../../repo-cache/repo-cache.ts";
import { createScheduler } from "../../scheduling/scheduler.ts";
import { startWorker } from "../../scheduling/worker.ts";
import { createMigratedTestDatabase } from "../database.ts";
import {
  type AccessToken,
  accessLevel,
  type GitlabAdmin,
  gitlabAdmin,
  type TestProject,
  uniqueName,
} from "./fixture.ts";

let admin: GitlabAdmin | undefined;
export const gitlab = () => {
  admin ??= gitlabAdmin();
  return admin;
};

export const baseFile = Array.from({ length: 30 }, (_, i) => `line${i + 1}`);
export const changedFile = [
  ...baseFile.slice(0, 4),
  ...baseFile.slice(5, 9),
  "changed a",
  "changed b",
  ...baseFile.slice(10),
];

export const lines = (all: string[]) => `${all.join("\n")}\n`;

export type Setup = {
  project: TestProject;
  bot: AccessToken;
  iid: number;
  branch: string;
  sql: postgres.Sql;
  forgeInstanceId: number;
  projectRowId: number;
  changeRequestId: number;
};

export async function mergeRequestSha(projectId: number, iid: number) {
  return (
    await gitlab().api<{ sha: string }>(
      "GET",
      `projects/${projectId}/merge_requests/${iid}`,
    )
  ).sha;
}

export type CommitAction = {
  action: "create" | "update" | "delete";
  file_path: string;
  content?: string;
};

export async function push(setup: Setup, content: string) {
  await pushCommit(setup, {
    actions: [{ action: "update", file_path: "src/app.ts", content }],
  });
}

/** Commits to the source branch and waits until the merge request head moves. */
export async function pushCommit(
  setup: Setup,
  commit: { actions: CommitAction[]; force?: boolean; startSha?: string },
) {
  const before = await mergeRequestSha(setup.project.id, setup.iid);
  await gitlab().api(
    "POST",
    `projects/${setup.project.id}/repository/commits`,
    {
      branch: setup.branch,
      commit_message: "push",
      actions: commit.actions,
      ...(commit.force && { force: true, start_sha: commit.startSha }),
    },
  );
  await headMoved(setup, before);
}

// GitLab moves the merge request `sha` before `diff_refs`; a Run reading the stale diff_refs ends superseded.
export async function headMoved(setup: Setup, before: string) {
  for (let i = 0; i < 120; i++) {
    const mr = await gitlab().api<{
      sha: string;
      diff_refs: { head_sha: string } | null;
    }>("GET", `projects/${setup.project.id}/merge_requests/${setup.iid}`);
    if (mr.sha !== before && mr.diff_refs?.head_sha === mr.sha) return;
    await sleep(250);
  }
  throw new Error("merge request head did not move");
}

export async function setUp(
  options: { title?: string; targetBranch?: string } = {},
) {
  const group = await gitlab().createGroup(uniqueName("crunch-it-publish"));
  const project = await gitlab().createProject(group.id, uniqueName("app"));
  await gitlab().api("POST", `projects/${project.id}/repository/commits`, {
    branch: project.defaultBranch,
    commit_message: "base",
    actions: [
      { action: "create", file_path: "src/app.ts", content: lines(baseFile) },
    ],
  });
  const target = options.targetBranch ?? project.defaultBranch;
  const created = await gitlab().api<{ commit: { id: string } }>(
    "POST",
    `projects/${project.id}/repository/branches`,
    { branch: uniqueName("start"), ref: project.defaultBranch },
  );
  if (target !== project.defaultBranch)
    await gitlab().api("POST", `projects/${project.id}/repository/branches`, {
      branch: target,
      ref: project.defaultBranch,
    });
  const branch = uniqueName("change");
  await gitlab().api("POST", `projects/${project.id}/repository/commits`, {
    branch,
    start_sha: created.commit.id,
    commit_message: "change",
    actions: [
      {
        action: "update",
        file_path: "src/app.ts",
        content: lines(changedFile),
      },
    ],
  });
  const mr = await gitlab().openMergeRequest(project.id, {
    source_branch: branch,
    target_branch: target,
    title: options.title ?? "Change app",
  });
  const bot = await gitlab().createProjectAccessToken(
    project.id,
    accessLevel.developer,
  );

  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
  onTestFinished(() => sql.end());
  const [forge] = await sql<{ id: string }[]>`
    insert into forge_instance (kind, base_url, version, metadata)
    values ('gitlab', ${gitlab().baseUrl}, '19.6.2',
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
      ${project.path}, ${project.defaultBranch}, true, 1)
    returning id`;
  const [changeRequest] = await sql<{ id: string }[]>`
    insert into change_request (project_id, iid, target_branch, state, draft)
    values (${projectRow?.id ?? 0}, ${mr.iid}, ${target}, 'opened', false)
    returning id`;
  const setup = {
    project,
    bot,
    iid: mr.iid,
    branch,
    sql,
    forgeInstanceId: Number(forge?.id),
    projectRowId: Number(projectRow?.id),
    changeRequestId: Number(changeRequest?.id),
  };
  await diffs(setup);
  return setup;
}

export const finding = (overrides: Partial<Finding>): Finding => ({
  severity: "medium",
  title: "Finding",
  category: "correctness",
  path: "src/app.ts",
  startLine: 1,
  endLine: 1,
  side: "new",
  message: "Finding.",
  ...overrides,
});

export const submit = (f: Finding) => ({ name: "submit_finding", args: f });

/** A reply Run's model answer: `submit_reply` with the text, then a closing turn. */
export const answered = (text: string, delayMs?: number) => [
  {
    toolCalls: [{ name: "submit_reply", args: { text } }],
    ...(delayMs === undefined ? {} : { delayMs }),
  },
  { text: "done" },
];

export const testHost: RunConfigHost = {
  forges: [],
  allowedContextRefs: [],
  webAllowed: false,
  webTools: [],
  prompts: {},
  approvalAllowed: false,
  budgets: defaultBudgets,
  learningsAllowed: false,
  learningCaps: defaultLearningCaps,
};

export type WorkerOptions = {
  owner?: string;
  fetch?: typeof fetch;
  host?: Partial<RunConfigHost>;
  prices?: Record<string, Price>;
  /** Replaces the scenario model's roles. */
  models?: (scenario: RoleModels) => RoleModels;
};

export async function startRunWorker(
  setup: Setup,
  scenario: Scenario,
  options: WorkerOptions = {},
) {
  const model = await startScenarioModel(scenario);
  onTestFinished(model.close);
  const root = await mkdtemp(join(tmpdir(), "crunch-it-publish-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const forge = { env: { BOT_TOKEN: setup.bot.token }, fetch: options.fetch };
  const execution = reviewExecution({
    sql: setup.sql,
    repoCache: createRepoCache({
      cacheDir: join(root, "cache"),
      runDir: join(root, "runs"),
      maxAgeMs: 60_000,
      maxSizeBytes: 1 << 30,
    }),
    forge,
    host: { ...testHost, ...options.host },
    mode: "development",
    models: options.models?.({ ...model.models, fallback: model.fallback }) ?? {
      ...model.models,
      fallback: model.fallback,
    },
    env: model.env,
    prices: options.prices,
    caps: {
      review: { maxTurns: 10, maxTokens: 100_000 },
      reply: { maxTurns: 10, maxTokens: 100_000 },
    },
    profiles: noProfile,
    simulated: true,
    diffRefsRetryMs: 200,
  });
  if (!execution.ok) throw new Error(execution.error);
  const notices = { sql: setup.sql, forge, simulated: true };
  const worker = startWorker({
    sql: setup.sql,
    owner: options.owner ?? "w1",
    readLiveState: gitlabLiveState(setup.sql, forge),
    execute: execution.value,
    cleanup: cleanupExecution(notices),
    onRunNotice: runNotices(notices),
    timing: { leaseMs: 10_000, heartbeatMs: 1000, marginMs: 3000, pollMs: 100 },
  });
  onTestFinished(() => worker.stop());
  return { stop: worker.stop, model };
}

export async function scheduleRun(
  setup: Setup,
  kind: "review" | "cleanup" = "review",
  explicit = true,
) {
  await setup.sql.begin((tx) =>
    createScheduler().scheduleRun(tx, {
      changeRequestId: setup.changeRequestId,
      kind,
      window: "command",
      explicit,
    }),
  );
}

/** The newest Run once it has ended, skipping retry delays. */
export async function settledRun(setup: Setup) {
  let row: { id: string; state: string; error: string | null } | undefined;
  await expect
    .poll(
      async () => {
        await setup.sql`
          update run set not_before = now()
          where change_request_id = ${setup.changeRequestId} and state = 'retry_wait'`;
        [row] = await setup.sql<
          { id: string; state: string; error: string | null }[]
        >`
          select id::text, state, error from run
          where change_request_id = ${setup.changeRequestId}
          order by id desc limit 1`;
        return row?.state;
      },
      { timeout: 90_000, interval: 250 },
    )
    .not.toMatch(/^(queued|running|publishing|retry_wait)$/);
  if (!row) return row;
  if (row.state === "superseded") await reportSuperseded(setup, row.id);
  return { state: row.state, error: row.error };
}

/** Says which head check superseded the Run and what GitLab reports now. */
async function reportSuperseded(setup: Setup, runId: string) {
  const [run] = await setup.sql<
    { stopReason: string | null; headSha: string | null }[]
  >`
    select stop_reason as "stopReason", head_sha as "headSha" from run
    where id = ${runId}`;
  const mr = await gitlab().api<{
    sha: string;
    diff_refs: { head_sha: string } | null;
  }>("GET", `projects/${setup.project.id}/merge_requests/${setup.iid}`);
  console.warn(
    `Run superseded (${run?.stopReason ?? "no stop reason"}): pinned ${run?.headSha}, merge request sha ${mr.sha}, diff_refs head ${mr.diff_refs?.head_sha}`,
  );
}

export async function runReview(setup: Setup, explicit = true) {
  await scheduleRun(setup, "review", explicit);
  return settledRun(setup);
}

export function asBot(setup: Setup, fetcher?: typeof fetch) {
  return gitlabClient(gitlab().baseUrl, setup.bot.token, { fetch: fetcher });
}

export async function botDiscussions(setup: Setup) {
  const all = await gitlab().api<GitlabDiscussion[]>(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/discussions?per_page=100`,
  );
  return all.filter(
    (d) =>
      d.notes[0]?.author.id === setup.bot.userId &&
      !d.notes[0].system &&
      noteMarker(d.notes[0].body) !== statusMarker,
  );
}

export async function statusNotes(setup: Setup) {
  const notes = await gitlab().api<GitlabNote[]>(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/notes?per_page=100`,
  );
  return notes.filter(
    (n) =>
      n.author.id === setup.bot.userId && noteMarker(n.body) === statusMarker,
  );
}

export async function approvedBy(setup: Setup) {
  const approvals = await gitlab().api<{ approved_by: unknown[] }>(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/approvals`,
  );
  return approvals.approved_by;
}

export async function reviewerStates(setup: Setup) {
  const reviewers = await gitlab().api<
    { user: { id: number }; state: string }[]
  >(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/reviewers`,
  );
  return reviewers.map((r) => ({ userId: r.user.id, state: r.state }));
}

export async function diffs(
  setup: Setup,
): Promise<{ headSha: string; diffs: GitlabDiff[] }> {
  let mr: { diff_refs: { base_sha: string; head_sha: string } | null } = {
    diff_refs: null,
  };
  while (mr.diff_refs === null) {
    mr = await gitlab().api(
      "GET",
      `projects/${setup.project.id}/merge_requests/${setup.iid}`,
    );
    if (mr.diff_refs === null) await sleep(250);
  }
  const compared = await gitlab().api<{ diffs: never[] }>(
    "GET",
    `projects/${setup.project.id}/repository/compare?from=${mr.diff_refs.base_sha}&to=${mr.diff_refs.head_sha}&straight=true`,
  );
  return { headSha: mr.diff_refs.head_sha, diffs: compared.diffs };
}
