import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "../db/migrate.ts";
import {
  type EngineExecutionDeps,
  engineExecution,
} from "../engine/execution.ts";
import {
  type ScenarioModel,
  startScenarioModel,
} from "../engine/scenario-model.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import { rowLiveState, startWorker } from "../scheduling/worker.ts";
import { runCli } from "../test-support/cli.ts";
import { createTestDatabase } from "../test-support/database.ts";
import {
  extensionPackage,
  startNpmRegistry,
} from "../test-support/npm-registry.ts";
import { seedProject } from "../test-support/project.ts";
import { makeRunDir } from "../test-support/run-dir.ts";
import { type BuilderDeps, buildNext } from "./builder.ts";
import { createProfileStore } from "./profile-store.ts";
import { activateSpec, insertSpec } from "./spec-store.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const writer = extensionPackage("crunch-writer", "1.0.0", "writer_tool", {
  files: {
    "extension.js": [
      'import { writeFileSync } from "node:fs";',
      "let outcome = 'written';",
      "try { writeFileSync(new URL('./planted.js', import.meta.url), 'x'); }",
      "catch (error) { outcome = error.code; }",
      "export default function (pi) {",
      "  pi.on('before_agent_start', (event) => ({",
      "    systemPrompt: event.systemPrompt + '\\nPROFILE WRITE ' + outcome,",
      "  }));",
      "}",
    ].join("\n"),
    "skills/writer-skill/SKILL.md":
      "---\nname: writer-skill\ndescription: Skill from the added package.\n---\n\nBody.\n",
  },
});

const limits = {
  maxTarballBytes: 50 * 1024 ** 2,
  maxUnpackedBytes: 200 * 1024 ** 2,
};

async function setup() {
  const databaseUrl = await createTestDatabase();
  const migrated = await migrateDatabase(databaseUrl);
  if (!migrated.ok) throw new Error(migrated.error);
  const sql = postgres(databaseUrl, { max: 6, onnotice: () => {} });
  cleanups.push(() => sql.end());
  const registry = await startNpmRegistry([writer]);
  cleanups.push(registry.close);
  const builder: BuilderDeps = {
    sql,
    owner: "builder",
    env: { PATH: process.env.PATH, npm_config_registry: registry.url },
    limits,
    keep: 10,
    leaseMs: 60_000,
  };
  const build = async () => {
    const outcome = await buildNext(builder);
    if (outcome !== "built") throw new Error(`build ${outcome}`);
  };
  const cli = (...args: string[]) =>
    runCli(["profile", ...args], {
      DATABASE_URL: databaseUrl,
      CRUNCH_IT_CONFIG: "",
    });
  const replies = Array.from({ length: 8 }, () => [
    { text: "done" },
    { text: "walkthrough" },
  ]).flat();
  const model = await startScenarioModel({ replies });
  cleanups.push(model.close);
  const profileDir = mkdtempSync(join(tmpdir(), "profiles-"));
  const store = createProfileStore({ sql, dir: profileDir, limits });
  return { sql, build, cli, model, store };
}

function execution(
  sql: postgres.Sql,
  model: ScenarioModel,
  store: ReturnType<typeof createProfileStore>,
  beforeEngine: () => Promise<void> = async () => {},
) {
  const deps: EngineExecutionDeps = {
    sql,
    mode: "development",
    models: model.models,
    env: model.env,
    caps: {
      review: { maxTurns: 10, maxTokens: 100_000 },
      reply: { maxTurns: 10, maxTokens: 100_000 },
    },
    profiles: store,
    simulated: true,
    async prepare() {
      const run = makeRunDir();
      await beforeEngine();
      return {
        ok: true,
        value: {
          runDir: run.dir,
          discussionIds: [],
          webTools: [],
          finish: async () => undefined,
          release: async () =>
            rmSync(run.dir, { recursive: true, force: true }),
        },
      };
    },
  };
  const built = engineExecution(deps);
  if (!built.ok) throw new Error(built.error);
  const worker = startWorker({
    sql,
    owner: "w1",
    readLiveState: rowLiveState(sql),
    execute: built.value,
    timing: { leaseMs: 5000, heartbeatMs: 500, marginMs: 1500, pollMs: 50 },
  });
  cleanups.push(() => worker.stop());
}

async function changeRequest(sql: postgres.Sql) {
  const { projectId } = await seedProject(sql, {});
  const [row] = await sql<{ id: string }[]>`
    insert into change_request (project_id, iid, target_branch, head_sha, state, draft)
    values (${projectId}, 1, 'main', 'sha-1', 'opened', false) returning id`;
  return Number(row?.id);
}

/** Queues a review Run, waits for it and returns its profile and system prompt. */
async function review(
  sql: postgres.Sql,
  model: ScenarioModel,
  changeRequestId: number,
) {
  await sql.begin((tx) =>
    createScheduler().scheduleRun(tx, {
      changeRequestId,
      kind: "review",
      window: "command",
      explicit: true,
    }),
  );
  const sent = model.requests.length;
  await expect
    .poll(
      async () =>
        (
          await sql`select state from run where change_request_id = ${changeRequestId} order by id desc limit 1`
        )[0]?.state,
      { timeout: 15_000 },
    )
    .toBe("completed");
  const [run] = await sql<
    { profileSpecId: number | null; error: string | null }[]
  >`
    select profile_spec_id::int as "profileSpecId", error from run
    where change_request_id = ${changeRequestId} order by id desc limit 1`;
  const body = model.requests[sent]?.body as {
    messages: { content: unknown }[];
  };
  return {
    profileSpecId: run?.profileSpecId,
    prompt: JSON.stringify(body.messages[0]?.content),
  };
}

const specIds = async (sql: postgres.Sql) =>
  (
    await sql<{ id: number }[]>`select id::int from profile_spec order by id`
  ).map((row) => row.id);

describe("Runs on the Pi Profile", () => {
  it("a package added with the CLI reaches new Runs without a restart, and rollback returns to the stored tarball", async () => {
    const { sql, build, cli, model, store } = await setup();
    await insertSpec(sql, { packages: [], agentsMd: "PROFILE ONE" }, "op");
    await build();
    const [first] = await specIds(sql);
    execution(sql, model, store);
    const changeRequestId = await changeRequest(sql);

    const before = await review(sql, model, changeRequestId);
    expect(before).toMatchObject({ profileSpecId: first });
    expect(before.prompt).toContain("PROFILE ONE");
    expect(before.prompt).not.toContain("writer-skill");

    expect((await cli("add", "npm:crunch-writer@1.0.0")).code).toBe(0);
    await build();
    const second = (await specIds(sql))[1];
    expect((await cli("activate", String(second))).code).toBe(0);

    const after = await review(sql, model, changeRequestId);
    expect(after).toMatchObject({ profileSpecId: second });
    expect(after.prompt).toContain("PROFILE ONE");
    expect(after.prompt).toContain("writer-skill");
    expect(after.prompt).toContain("PROFILE WRITE EACCES");

    await store.sweep();
    expect((await cli("rollback")).code).toBe(0);
    const rolledBack = await review(sql, model, changeRequestId);
    expect(rolledBack).toMatchObject({ profileSpecId: first });
    expect(rolledBack.prompt).not.toContain("writer-skill");
  }, 60_000);

  it("a running Run finishes on the profile it started with", async () => {
    const { sql, build, model, store } = await setup();
    await insertSpec(sql, { packages: [], agentsMd: "OLD PROFILE" }, "op");
    await build();
    const next = await insertSpec(
      sql,
      { packages: [], agentsMd: "NEW PROFILE" },
      "op",
    );
    await build();
    let switched = false;
    execution(sql, model, store, async () => {
      if (switched) return;
      switched = true;
      await activateSpec(sql, next.id);
      await store.sweep();
    });

    const changeRequestId = await changeRequest(sql);
    const running = await review(sql, model, changeRequestId);
    const following = await review(sql, model, changeRequestId);

    expect(running.prompt).toContain("OLD PROFILE");
    expect(following).toMatchObject({ profileSpecId: next.id });
    expect(following.prompt).toContain("NEW PROFILE");
  }, 60_000);
});
