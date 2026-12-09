import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  defaultBudgets,
  defaultLearningCaps,
  noteMarker,
  statusMarker,
} from "@crunch-it/core";
import postgres from "postgres";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { noProfile } from "../engine/execution.ts";
import {
  type Scenario,
  type ScenarioModel,
  startScenarioModel,
} from "../engine/scenario-model.ts";
import type { GitlabNote } from "../forge/gitlab.ts";
import { gitlabLiveState } from "../publishing/forge-context.ts";
import { reviewExecution } from "../publishing/review-execution.ts";
import { createRepoCache } from "../repo-cache/repo-cache.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import { startWorker } from "../scheduling/worker.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import {
  type AccessToken,
  accessLevel,
  type GitlabAdmin,
  gitlabAdmin,
  uniqueName,
} from "../test-support/gitlab/fixture.ts";
import type { RunConfigHost } from "./run-config.ts";

type Files = Record<string, string>;

let gitlab: GitlabAdmin;
beforeAll(() => {
  gitlab = gitlabAdmin();
});

const app = "export const value = 1;\n";
const changedApp = "export const value = 2;\n";

type Options = {
  defaultFiles?: Files;
  target?: { name: string; files?: Files; protect?: string };
  headFiles?: Files;
  fork?: boolean;
  labels?: string[];
  groupSettings?: string;
  subgroupSettings?: string;
  /** Puts the project one subgroup deeper, below the subgroup's settings. */
  nested?: boolean;
};

type Setup = {
  projectId: number;
  iid: number;
  sql: postgres.Sql;
  changeRequestId: number;
  bot: AccessToken;
  host: RunConfigHost;
  env: Record<string, string>;
};

async function commit(
  projectId: number,
  branch: string,
  files: Files,
  existing: Files = {},
  startSha?: string,
) {
  const created = await gitlab.api<{ id: string }>(
    "POST",
    `projects/${projectId}/repository/commits`,
    {
      branch,
      start_sha: startSha,
      commit_message: "files",
      actions: Object.entries(files).map(([path, content]) => ({
        action: path in existing ? "update" : "create",
        file_path: path,
        content,
      })),
    },
  );
  return created.id;
}

async function settingsProject(namespaceId: number, content: string) {
  const project = await gitlab.api<{ id: number; default_branch: string }>(
    "POST",
    "projects",
    {
      name: "crunch-it-settings",
      path: "crunch-it-settings",
      namespace_id: namespaceId,
      initialize_with_readme: true,
      visibility: "private",
    },
  );
  await commit(project.id, project.default_branch, {
    ".crunch-it.yml": content,
  });
}

async function forkOf(projectId: number) {
  const namespace = await gitlab.createGroup(uniqueName("crunch-it-fork"));
  const fork = await gitlab.api<{ id: number }>(
    "POST",
    `projects/${projectId}/fork`,
    { namespace_id: namespace.id, path: uniqueName("fork") },
  );
  for (let i = 0; i < 240; i++) {
    const read = await gitlab.api<{ import_status: string }>(
      "GET",
      `projects/${fork.id}`,
    );
    if (read.import_status === "finished") return fork.id;
    await sleep(250);
  }
  throw new Error("fork did not finish");
}

async function setUp(options: Options = {}): Promise<Setup> {
  const group = await gitlab.createGroup(uniqueName("crunch-it-config"));
  const subgroup = await gitlab.createGroup(uniqueName("sub"), group.id);
  const projectGroup = options.nested
    ? await gitlab.createGroup(uniqueName("deep"), subgroup.id)
    : subgroup;
  const project = await gitlab.createProject(
    projectGroup.id,
    uniqueName("app"),
  );
  const defaultFiles = { "src/app.ts": app, ...options.defaultFiles };
  let targetSha = await commit(project.id, project.defaultBranch, defaultFiles);
  if (options.groupSettings !== undefined)
    await settingsProject(group.id, options.groupSettings);
  if (options.subgroupSettings !== undefined)
    await settingsProject(subgroup.id, options.subgroupSettings);

  let target = project.defaultBranch;
  let targetFiles = defaultFiles;
  if (options.target) {
    target = options.target.name;
    await gitlab.api("POST", `projects/${project.id}/repository/branches`, {
      branch: target,
      ref: targetSha,
    });
    if (options.target.files) {
      targetSha = await commit(
        project.id,
        target,
        options.target.files,
        defaultFiles,
      );
      targetFiles = { ...defaultFiles, ...options.target.files };
    }
    if (options.target.protect)
      await gitlab.api("POST", `projects/${project.id}/protected_branches`, {
        name: options.target.protect,
      });
  }

  const sourceProject = options.fork ? await forkOf(project.id) : project.id;
  const branch = uniqueName("change");
  await commit(
    sourceProject,
    branch,
    { "src/app.ts": changedApp, ...options.headFiles },
    targetFiles,
    targetSha,
  );
  const mr = await gitlab.openMergeRequest(sourceProject, {
    source_branch: branch,
    target_branch: target,
    target_project_id: project.id,
    title: "Change app",
    labels: options.labels?.join(","),
  });
  const bot = await gitlab.createProjectAccessToken(
    project.id,
    accessLevel.developer,
  );
  const reader = await gitlab.createGroupAccessToken(
    group.id,
    accessLevel.reporter,
    ["read_api"],
  );

  const databaseUrl = await createMigratedTestDatabase();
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
    insert into change_request (project_id, iid, target_branch, state, draft, is_fork)
    values (${projectRow?.id ?? 0}, ${mr.iid}, ${target}, 'opened', false,
      ${options.fork ?? false})
    returning id`;
  return {
    projectId: project.id,
    iid: mr.iid,
    sql,
    changeRequestId: Number(changeRequest?.id),
    bot,
    env: { BOT_TOKEN: bot.token, READ_TOKEN: reader.token },
    host: {
      forges: [
        {
          kind: "gitlab",
          baseUrl: gitlab.baseUrl,
          credentials: {
            bot: { tokenEnv: "BOT_TOKEN" },
            reader: { tokenEnv: "READ_TOKEN" },
          },
          groups: [
            {
              group: group.full_path,
              credential: "bot",
              discoveryCredential: "reader",
              includeSubgroups: true,
              registerWebhook: false,
            },
          ],
          projects: [],
        },
      ],
      allowedContextRefs: [],
      webAllowed: false,
      webTools: [],
      prompts: {},
      approvalAllowed: false,
      budgets: defaultBudgets,
      learningsAllowed: false,
      learningCaps: defaultLearningCaps,
    },
  };
}

const reviewScenario: Scenario = {
  replies: [
    {
      toolCalls: [
        {
          name: "submit_finding",
          args: {
            severity: "high",
            title: "Finding",
            category: "correctness",
            path: "src/app.ts",
            startLine: 1,
            endLine: 1,
            side: "new",
            message: "Changed value.",
          },
        },
      ],
    },
    { text: "done" },
    { text: "Walkthrough." },
  ],
};

async function startRunWorker(
  setup: Setup,
  options: {
    host?: Partial<RunConfigHost>;
    fetch?: typeof fetch;
    scenario?: Scenario;
  } = {},
): Promise<ScenarioModel> {
  const model = await startScenarioModel(options.scenario ?? reviewScenario);
  onTestFinished(model.close);
  const root = await mkdtemp(join(tmpdir(), "crunch-it-config-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const forge = { env: setup.env, fetch: options.fetch };
  const execution = reviewExecution({
    sql: setup.sql,
    repoCache: createRepoCache({
      cacheDir: join(root, "cache"),
      runDir: join(root, "runs"),
      maxAgeMs: 60_000,
      maxSizeBytes: 1 << 30,
    }),
    forge,
    host: { ...setup.host, ...options.host },
    mode: "development",
    models: model.models,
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
    readLiveState: gitlabLiveState(setup.sql, { env: setup.env }),
    execute: execution.value,
    timing: { leaseMs: 10_000, heartbeatMs: 1000, marginMs: 3000, pollMs: 100 },
  });
  onTestFinished(() => worker.stop());
  return model;
}

type RunRow = {
  state: string;
  stopReason: string | null;
  error: string | null;
  configHash: string | null;
};

async function runReview(setup: Setup, explicit = true) {
  await setup.sql.begin((tx) =>
    createScheduler().scheduleRun(tx, {
      changeRequestId: setup.changeRequestId,
      kind: "review",
      window: "command",
      explicit,
    }),
  );
  let row: RunRow | undefined;
  await expect
    .poll(
      async () => {
        [row] = await setup.sql<RunRow[]>`
          select state, stop_reason as "stopReason", error, config_hash as "configHash"
          from run where change_request_id = ${setup.changeRequestId}
          order by id desc limit 1`;
        return row?.state;
      },
      { timeout: 90_000, interval: 250 },
    )
    .not.toMatch(/^(queued|running|publishing)$/);
  return row as RunRow;
}

async function botNotes(setup: Setup) {
  const notes = await gitlab.api<GitlabNote[]>(
    "GET",
    `projects/${setup.projectId}/merge_requests/${setup.iid}/notes?per_page=100`,
  );
  return notes.filter((n) => n.author.id === setup.bot.userId && !n.system);
}

async function statusBody(setup: Setup) {
  const notes = await botNotes(setup);
  return notes.find((n) => noteMarker(n.body) === statusMarker)?.body ?? "";
}

async function reviewerStates(setup: Setup) {
  const reviewers = await gitlab.api<{ state: string }[]>(
    "GET",
    `projects/${setup.projectId}/merge_requests/${setup.iid}/reviewers`,
  );
  return reviewers.map((r) => r.state);
}

type ChatMessage = { role: string; content: unknown };

function sent(model: ScenarioModel) {
  const body = model.requests[0]?.body as { messages: ChatMessage[] };
  return {
    system: JSON.stringify(body.messages[0]?.content),
    prompt: JSON.stringify(
      body.messages.filter((m) => m.role === "user").at(-1)?.content,
    ),
  };
}

const configFile = (lines: string[]) => `${lines.join("\n")}\n`;

describe("config ref and Context Ref", () => {
  it("reads .crunch-it.yml and AGENTS.md from the default branch for an unprotected target and comments only", async () => {
    const setup = await setUp({
      defaultFiles: {
        ".crunch-it.yml": configFile(["instructions: from-default-branch"]),
        "AGENTS.md": "AGENTS from the default branch",
      },
      target: {
        name: uniqueName("feature"),
        files: {
          ".crunch-it.yml": configFile(["instructions: from-target-branch"]),
          "AGENTS.md": "AGENTS from the target branch",
        },
      },
    });
    const model = await startRunWorker(setup);

    const run = await runReview(setup);

    expect(run).toMatchObject({ state: "completed", error: null });
    expect(run.configHash).toMatch(/^[0-9a-f]{64}$/);
    const { system, prompt } = sent(model);
    expect(prompt).toContain("from-default-branch");
    expect(prompt).not.toContain("from-target-branch");
    expect(system).toContain("AGENTS from the default branch");
    expect(system).not.toContain("AGENTS from the target branch");
    expect(await reviewerStates(setup)).toEqual([]);
    expect(await statusBody(setup)).toMatch(/comment/i);
  });

  it("treats a target matching a protected wildcard as protected", async () => {
    const setup = await setUp({
      target: {
        name: `release/${uniqueName("v")}`,
        protect: "release/*",
        files: {
          ".crunch-it.yml": configFile(["instructions: from-release-branch"]),
        },
      },
    });
    const model = await startRunWorker(setup);

    expect(await runReview(setup)).toMatchObject({ state: "completed" });
    expect(sent(model).prompt).toContain("from-release-branch");
    expect(await reviewerStates(setup)).toEqual(["requested_changes"]);
  });

  it("fails the Run for retry when the branch API answers 502", async () => {
    const setup = await setUp({ target: { name: uniqueName("feature") } });
    await startRunWorker(setup, {
      fetch: async (input, init) =>
        String(input).includes("/repository/branches/")
          ? new Response("bad gateway", { status: 502 })
          : fetch(input, init),
    });

    const run = await runReview(setup);

    expect(run.state).toBe("retry_wait");
    expect(run.error).toContain("502");
    expect(await botNotes(setup)).toEqual([]);
  });

  it("loads AGENTS.md but never the project file from the head with context.ref: head", async () => {
    const setup = await setUp({
      defaultFiles: {
        ".crunch-it.yml": configFile([
          "instructions: from-default-branch",
          "context:",
          "  ref: head",
        ]),
        "AGENTS.md": "AGENTS from the default branch",
      },
      headFiles: {
        ".crunch-it.yml": configFile(["instructions: from-head"]),
        "AGENTS.md": "AGENTS from the head",
      },
    });
    const model = await startRunWorker(setup, {
      host: { allowedContextRefs: ["head"] },
    });

    expect(await runReview(setup)).toMatchObject({ state: "completed" });
    const { system, prompt } = sent(model);
    expect(prompt).toContain("from-default-branch");
    expect(prompt).not.toContain("from-head");
    expect(system).toContain("AGENTS from the head");
    expect(await reviewerStates(setup)).toEqual([]);
  });

  it("ignores context.ref: head on a fork Change Request", async () => {
    const setup = await setUp({
      defaultFiles: {
        ".crunch-it.yml": configFile(["context:", "  ref: head"]),
        "AGENTS.md": "AGENTS from the default branch",
      },
      headFiles: { "AGENTS.md": "AGENTS from the fork" },
      fork: true,
    });
    const model = await startRunWorker(setup, {
      host: { allowedContextRefs: ["head"] },
    });

    expect(await runReview(setup)).toMatchObject({ state: "completed" });
    const { system } = sent(model);
    expect(system).toContain("AGENTS from the default branch");
    expect(system).not.toContain("AGENTS from the fork");
    expect(await statusBody(setup)).toContain("fork");
  });
});

describe("config layers", () => {
  it("ignores a host-only key in the project file with a warning in the Status Comment", async () => {
    const setup = await setUp({
      defaultFiles: {
        ".crunch-it.yml": configFile([
          "language: German",
          "scenarioFile: /etc/passwd",
        ]),
      },
    });
    const model = await startRunWorker(setup);

    expect(await runReview(setup)).toMatchObject({ state: "completed" });
    expect(sent(model).prompt).toContain("German");
    expect(await statusBody(setup)).toContain(
      "host-only key `scenarioFile`, which is ignored",
    );
  });

  it("stacks the settings of every ancestor group and ignores an invalid project file with a notice", async () => {
    const setup = await setUp({
      nested: true,
      groupSettings: configFile([
        "instructions: from-top-group",
        "language: German",
      ]),
      subgroupSettings: configFile([
        "instructions: from-subgroup",
        "language: French",
      ]),
      defaultFiles: {
        ".crunch-it.yml": configFile(["review:", "  maxFindings: lots"]),
      },
    });
    const model = await startRunWorker(setup);

    expect(await runReview(setup)).toMatchObject({ state: "completed" });
    const { prompt } = sent(model);
    expect(prompt).toMatch(/from-top-group[\s\S]*from-subgroup/);
    expect(prompt).toContain("French");
    const status = await statusBody(setup);
    expect(status).toContain("project file is invalid");
    expect(status).toContain("so it is ignored");
  });
});

describe("auto-review filters", () => {
  it("skips an automatic Run for an ignored label or author, but not an explicit one", async () => {
    const setup = await setUp({
      labels: ["no-review"],
      defaultFiles: {
        ".crunch-it.yml": configFile([
          "autoReview:",
          "  ignoreAuthors: [root]",
        ]),
      },
    });
    await startRunWorker(setup);

    expect(await runReview(setup, false)).toMatchObject({
      state: "skipped",
      stopReason: "ignored_author",
    });
    expect(await botNotes(setup)).toEqual([]);

    expect(await runReview(setup, true)).toMatchObject({
      state: "completed",
    });
  });

  it("skips an automatic Run with the default ignore label", async () => {
    const setup = await setUp({ labels: ["no-review"] });
    await startRunWorker(setup);

    expect(await runReview(setup, false)).toMatchObject({
      state: "skipped",
      stopReason: "ignored_label",
    });
    expect(await botNotes(setup)).toEqual([]);
  });
});
