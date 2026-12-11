import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { startSupervisor } from "../runner/supervisor.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import {
  type ClaimedRun,
  type RunExecution,
  rowLiveState,
  startWorker,
} from "../scheduling/worker.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import { makeRunDir, sampleSnapshot } from "../test-support/run-dir.ts";
import type { RunReport } from "./client.ts";
import {
  type EngineExecutionDeps,
  engineExecution,
  noProfile,
} from "./execution.ts";
import { type Scenario, startScenarioModel } from "./scenario-model.ts";

const findingScenario: Scenario = {
  replies: [
    {
      toolCalls: [
        {
          name: "submit_finding",
          args: {
            severity: "medium",
            title: "Finding",
            category: "correctness",
            path: "src/app.ts",
            startLine: 2,
            endLine: 2,
            side: "new",
            message: "Off by one.",
          },
        },
      ],
    },
    { text: "done" },
    { text: "Adds a loop." },
  ],
};

async function database() {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
  onTestFinished(() => sql.end());
  return sql;
}

async function deps(
  sql: postgres.Sql,
  overrides: Partial<EngineExecutionDeps> = {},
  runRoot = tmpdir(),
  scenario = findingScenario,
) {
  const model = await startScenarioModel(scenario);
  onTestFinished(model.close);
  const reports: [ClaimedRun, RunReport][] = [];
  const setup: EngineExecutionDeps = {
    sql,
    mode: "development",
    models: model.models,
    prices: {},
    env: model.env,
    caps: {
      review: { maxTurns: 10, maxTokens: 100_000 },
      reply: { maxTurns: 10, maxTokens: 100_000 },
    },
    profiles: noProfile,
    simulated: true,
    async prepare(claimed) {
      const run = makeRunDir(sampleSnapshot, runRoot);
      return {
        ok: true,
        value: {
          runDir: run.dir,
          discussionIds: [],
          webTools: [],
          async finish(report) {
            reports.push([claimed, report]);
            return undefined;
          },
          release: async () =>
            rmSync(run.dir, { recursive: true, force: true }),
        },
      };
    },
    ...overrides,
  };
  return { setup, reports, model };
}

async function scheduleReview(sql: postgres.Sql) {
  const { projectId } = await seedProject(sql, {});
  const [row] = await sql<{ id: string }[]>`
    insert into change_request (project_id, iid, target_branch, head_sha, state, draft)
    values (${projectId}, 1, 'main', 'sha-1', 'opened', false) returning id`;
  const changeRequestId = Number(row?.id);
  await sql.begin((tx) =>
    createScheduler().scheduleRun(tx, {
      changeRequestId,
      kind: "review",
      window: "command",
      explicit: true,
    }),
  );
  return changeRequestId;
}

function work(sql: postgres.Sql, execute: RunExecution) {
  const worker = startWorker({
    sql,
    owner: "w1",
    readLiveState: rowLiveState(sql),
    execute,
    timing: { leaseMs: 5000, heartbeatMs: 500, marginMs: 1500, pollMs: 50 },
  });
  onTestFinished(() => worker.stop());
}

type RunRow = {
  id: string;
  state: string;
  attempt: number;
  error: string;
  stopReason: string | null;
};

const runRow = async (sql: postgres.Sql, changeRequestId: number) =>
  (
    await sql<RunRow[]>`
      select id, state, attempt, error, stop_reason as "stopReason" from run
      where change_request_id = ${changeRequestId}`
  )[0];

async function completeReviewRun(sql: postgres.Sql, execute: RunExecution) {
  const changeRequestId = await scheduleReview(sql);
  work(sql, execute);
  await expect
    .poll(() => runRow(sql, changeRequestId), { timeout: 10_000 })
    .toMatchObject({ state: "completed", error: null });
}

describe("engine execution in the worker loop", () => {
  it("refuses to run the engine as a plain child process in production mode", async () => {
    const { setup } = await deps(await database(), { mode: "production" });
    expect(engineExecution(setup)).toMatchObject({ ok: false });
  });

  it("a claimed review Run runs the engine and hands over its report", async () => {
    const sql = await database();
    const { setup, reports } = await deps(sql);
    const execution = engineExecution(setup);
    if (!execution.ok) throw new Error(execution.error);

    await completeReviewRun(sql, execution.value);

    expect(reports).toEqual([expectedReport]);
  });

  it("in production mode runs the engine through the runner's control socket, without the model key", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "crunch-it-runs-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const socketPath = join(root, "runner.sock");
    const sql = await database();
    const { setup, reports } = await deps(sql, {}, root);
    const supervisor = await startSupervisor({
      socketPath,
      runDir: root,
      env: setup.env,
      watchdogMs: 60_000,
    });
    if (!supervisor.ok) throw new Error(supervisor.error);
    onTestFinished(() => supervisor.value.close());
    const execution = engineExecution({
      ...setup,
      mode: "production",
      env: {},
      runnerSocket: socketPath,
    });
    if (!execution.ok) throw new Error(execution.error);

    await completeReviewRun(sql, execution.value);

    expect(reports).toEqual([expectedReport]);
  });
});

describe("model calls and their cost", () => {
  it("stores every model call with its tokens, priced from the host's table; an unpriced model has no cost", async () => {
    const sql = await database();
    const { setup } = await deps(
      sql,
      {
        prices: {
          "scenario-review": {
            input: 3,
            output: 15,
            cacheRead: 0.3,
            cacheWrite: 3.75,
          },
        },
      },
      tmpdir(),
      {
        replies: [
          {
            toolCalls: [{ name: "get_diff", args: {} }],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 200,
              prompt_tokens_details: { cached_tokens: 400 },
            },
          },
          {
            text: "done",
            usage: { prompt_tokens: 1500, completion_tokens: 100 },
          },
          {
            text: "Walkthrough.",
            usage: { prompt_tokens: 300, completion_tokens: 50 },
          },
        ],
      },
    );
    const execution = engineExecution(setup);
    if (!execution.ok) throw new Error(execution.error);

    await completeReviewRun(sql, execution.value);

    const calls = await sql`
      select role, model, input_tokens as input, output_tokens as output,
        cached_tokens as cached, cost::float8 as cost
      from model_call order by id`;
    expect(calls).toEqual([
      {
        role: "review",
        model: "scenario-review",
        input: 600,
        output: 200,
        cached: 400,
        cost: 0.00492,
      },
      {
        role: "review",
        model: "scenario-review",
        input: 1500,
        output: 100,
        cached: 0,
        cost: 0.006,
      },
      {
        role: "summary",
        model: "scenario-summary",
        input: 300,
        output: 50,
        cached: 0,
        cost: null,
      },
    ]);
  });

  it("a broken endpoint gets exactly three attempts, the last on the fallback model", async () => {
    const sql = await database();
    const { setup, model } = await deps(sql, {}, tmpdir(), {
      replies: [{ text: "done" }, { text: "Walkthrough." }],
    });
    const broken = { ...model.models.review, baseUrl: "http://127.0.0.1:9/v1" };
    const execution = engineExecution({
      ...setup,
      models: { review: broken, summary: broken, fallback: model.fallback },
    });
    if (!execution.ok) throw new Error(execution.error);
    const changeRequestId = await scheduleReview(sql);
    work(sql, execution.value);

    for (const attempt of [2, 3]) {
      await expect
        .poll(() => runRow(sql, changeRequestId), { timeout: 10_000 })
        .toMatchObject({ state: "retry_wait", attempt });
      await sql`update run set not_before = now() where change_request_id = ${changeRequestId}`;
    }
    await expect
      .poll(() => runRow(sql, changeRequestId), { timeout: 10_000 })
      .toMatchObject({ state: "completed", attempt: 3 });

    expect(model.requests.map((request) => request.model)).toEqual([
      "scenario-fallback",
      "scenario-fallback",
    ]);
    const calls =
      await sql`select role, fallback, model from model_call order by id`;
    expect(calls.slice(-2)).toEqual([
      { role: "review", fallback: true, model: "scenario-fallback" },
      { role: "summary", fallback: true, model: "scenario-fallback" },
    ]);
  }, 30_000);

  it("a request the endpoint rejects ends the Run after one attempt, without the fallback on the same endpoint, and names the hop", async () => {
    const sql = await database();
    const { setup, model } = await deps(sql, {}, tmpdir(), {
      replies: [{ status: 400 }],
    });
    const execution = engineExecution({
      ...setup,
      models: { ...model.models, fallback: model.fallback },
    });
    if (!execution.ok) throw new Error(execution.error);
    const changeRequestId = await scheduleReview(sql);
    work(sql, execution.value);

    await expect
      .poll(() => runRow(sql, changeRequestId), { timeout: 10_000 })
      .toMatchObject({ state: "failed", attempt: 1, stopReason: "error" });
    const { error } = (await runRow(sql, changeRequestId)) as RunRow;
    expect(error).toMatch(
      /^review model scenario-review at 127\.0\.0\.1:\d+ answered 400: .*scenario failure/,
    );
    expect(model.requests).toHaveLength(1);
  }, 30_000);

  it("a rejected request moves straight to a fallback model on another endpoint", async () => {
    const sql = await database();
    const { setup, model } = await deps(sql, {}, tmpdir(), {
      replies: [{ status: 401 }],
    });
    const other = await startScenarioModel({
      replies: [{ text: "done" }, { text: "Walkthrough." }],
    });
    onTestFinished(other.close);
    const execution = engineExecution({
      ...setup,
      env: { ...setup.env, ...other.env },
      models: { ...model.models, fallback: other.fallback },
    });
    if (!execution.ok) throw new Error(execution.error);
    const changeRequestId = await scheduleReview(sql);
    work(sql, execution.value);

    // No backoff before the fallback attempt: it is claimed straight away.
    await expect
      .poll(() => runRow(sql, changeRequestId), { timeout: 10_000 })
      .toMatchObject({ state: "completed", attempt: 3 });
    expect(model.requests).toHaveLength(1);
    expect(other.requests.map((request) => request.model)).toEqual([
      "scenario-fallback",
      "scenario-fallback",
    ]);
  }, 30_000);

  it("stops the engine mid-loop at the cost cap and reports budget_exceeded", async () => {
    const sql = await database();
    const [submitted] = findingScenario.replies;
    if (!submitted || !("toolCalls" in submitted))
      throw new Error("no tool call");
    const { setup, reports, model } = await deps(sql, {}, tmpdir(), {
      replies: [
        {
          toolCalls: submitted.toolCalls,
          usage: { prompt_tokens: 1000, completion_tokens: 100 },
        },
        { text: "done", delayMs: 5000 },
        { text: "Adds a loop." },
      ],
    });
    const price = { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 };
    const execution = engineExecution({
      ...setup,
      prices: { "scenario-review": price },
      maxCostUsd: 0.5,
    });
    if (!execution.ok) throw new Error(execution.error);
    const changeRequestId = await scheduleReview(sql);
    work(sql, execution.value);

    await expect
      .poll(() => runRow(sql, changeRequestId), { timeout: 4000 })
      .toMatchObject({
        state: "budget_exceeded",
        stopReason: "budget_exceeded",
      });
    expect(reports.map(([, report]) => report.stopReason)).toEqual([
      "budget_exceeded",
    ]);
    expect(model.requests.map((request) => request.model)).not.toContain(
      "scenario-summary",
    );
  }, 30_000);

  it.each([429, 503])(
    "a request answered %i is retried as before",
    async (status) => {
      const sql = await database();
      const { setup } = await deps(sql, {}, tmpdir(), {
        replies: [{ status }, { status }, { status }],
      });
      const execution = engineExecution(setup);
      if (!execution.ok) throw new Error(execution.error);
      const changeRequestId = await scheduleReview(sql);
      work(sql, execution.value);

      await expect
        .poll(() => runRow(sql, changeRequestId), { timeout: 10_000 })
        .toMatchObject({ state: "retry_wait", attempt: 2 });
      const { error } = (await runRow(sql, changeRequestId)) as RunRow;
      expect(error).toMatch(/^review model scenario-review at \S+ answered /);
    },
    30_000,
  );
});

const expectedReport = [
  expect.objectContaining({ kind: "review" }),
  expect.objectContaining({
    stopReason: "completed",
    simulated: true,
    findings: [expect.objectContaining({ message: "Off by one." })],
    walkthrough: "Adds a loop.",
  }),
];
