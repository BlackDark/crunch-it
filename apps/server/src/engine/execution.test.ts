import { rmSync } from "node:fs";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "../db/migrate.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import {
  type ClaimedRun,
  rowLiveState,
  startWorker,
} from "../scheduling/worker.ts";
import { createTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import { makeRunDir } from "../test-support/run-dir.ts";
import type { RunReport } from "./client.ts";
import { type EngineExecutionDeps, engineExecution } from "./execution.ts";
import { startScenarioModel } from "./scenario-model.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function deps(
  overrides: Partial<EngineExecutionDeps> = {},
): Promise<EngineExecutionDeps & { reports: [ClaimedRun, RunReport][] }> {
  const model = await startScenarioModel({
    replies: [
      {
        toolCalls: [
          {
            name: "submit_finding",
            args: {
              severity: "medium",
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
  });
  cleanups.push(model.close);
  const reports: [ClaimedRun, RunReport][] = [];
  return {
    mode: "development",
    models: model.models,
    env: model.env,
    caps: { maxTurns: 10, maxTokens: 100_000 },
    profile: { packageDirs: [] },
    simulated: true,
    async prepare(claimed) {
      const run = makeRunDir();
      return {
        ok: true,
        value: {
          runDir: run.dir,
          discussionIds: [],
          async finish(report) {
            reports.push([claimed, report]);
            return undefined;
          },
          release: async () =>
            rmSync(run.dir, { recursive: true, force: true }),
        },
      };
    },
    reports,
    ...overrides,
  };
}

describe("engine execution in the worker loop", () => {
  it("refuses to run the engine as a plain child process in production mode", async () => {
    const execution = engineExecution(await deps({ mode: "production" }));
    expect(execution).toMatchObject({ ok: false });
  });

  it("a claimed review Run runs the engine and hands over its report", async () => {
    const databaseUrl = await createTestDatabase();
    const migrated = await migrateDatabase(databaseUrl);
    if (!migrated.ok) throw new Error(migrated.error);
    const sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
    cleanups.push(() => sql.end());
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
    const setup = await deps();
    const execution = engineExecution(setup);
    if (!execution.ok) throw new Error(execution.error);

    const worker = startWorker({
      sql,
      owner: "w1",
      readLiveState: rowLiveState(sql),
      execute: execution.value,
      timing: { leaseMs: 5000, heartbeatMs: 500, marginMs: 1500, pollMs: 50 },
    });
    cleanups.push(() => worker.stop());

    await expect
      .poll(
        async () =>
          (
            await sql<{ state: string }[]>`
              select state from run where change_request_id = ${changeRequestId}`
          )[0]?.state,
        { timeout: 10_000 },
      )
      .toBe("completed");
    expect(setup.reports).toEqual([
      [
        expect.objectContaining({ changeRequestId, kind: "review" }),
        expect.objectContaining({
          stopReason: "completed",
          simulated: true,
          findings: [expect.objectContaining({ message: "Off by one." })],
          walkthrough: "Adds a loop.",
        }),
      ],
    ]);
  });
});
