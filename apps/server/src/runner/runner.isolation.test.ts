import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync, rmSync, symlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { EngineStart } from "@crunch-it/core";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import {
  type Connect,
  childProcess,
  runEngine,
  streamConnection,
} from "../engine/client.ts";
import {
  type Scenario,
  type ScenarioModel,
  startScenarioModel,
} from "../engine/scenario-model.ts";
import {
  composeEnv,
  composeFile,
} from "../test-support/isolation/global-setup.ts";
import {
  makeRunDir,
  makeSharedRunDir,
  skill,
  writeFile,
} from "../test-support/run-dir.ts";

const runs = inject("runs");
const exec = promisify(execFile);
const relayScript =
  "const s = require('node:net').connect(process.argv[1]); process.stdin.pipe(s); s.pipe(process.stdout); s.on('close', () => process.exit(0)); s.on('error', (e) => { console.error(e.message); process.exit(1); });";
const profile = { base: "/profile/base", probe: "/profile/probe" };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function composeArgs(...args: string[]) {
  return ["compose", "-f", composeFile, ...args];
}

async function inContainer(service: string, script: string) {
  const { stdout } = await exec(
    "docker",
    composeArgs(
      "exec",
      "-T",
      "-w",
      "/app/apps/server",
      service,
      "bun",
      "-e",
      script,
    ),
    { env: composeEnv(runs) },
  );
  return JSON.parse(stdout);
}

/** A connection from the worker container to the runner's control socket. */
function relay(): ChildProcess {
  const child = spawn(
    "docker",
    composeArgs(
      "exec",
      "-T",
      "worker",
      "bun",
      "-e",
      relayScript,
      "/ipc/runner.sock",
    ),
    { env: composeEnv(runs), stdio: ["pipe", "pipe", "inherit"] },
  );
  child.stdin?.on("error", () => {});
  cleanups.push(() => {
    child.kill();
  });
  return child;
}

const throughRunner: Connect = (start) => {
  const child = relay();
  if (!child.stdout || !child.stdin) throw new Error("relay has no stdio");
  return {
    ok: true,
    value: streamConnection(
      { input: child.stdout, output: child.stdin },
      start,
    ),
  };
};

async function scenarioModel(
  scenario: Scenario,
  reachableFromContainer = true,
) {
  const model = await startScenarioModel(
    scenario,
    reachableFromContainer
      ? { listen: "0.0.0.0", advertise: "host.docker.internal" }
      : undefined,
  );
  cleanups.push(model.close);
  return model;
}

async function sharedRunDir() {
  const run = await makeSharedRunDir(runs);
  cleanups.push(() => rmSync(run.dir, { recursive: true, force: true }));
  return run;
}

function startFor(
  runDir: string,
  model: ScenarioModel,
  packageDirs: string[] = [],
): EngineStart {
  return {
    type: "start",
    version: 1,
    kind: "review",
    runDir,
    models: model.models,
    caps: { maxTurns: 20, maxTokens: 1_000_000 },
    profile: { packageDirs },
    discussionIds: [],
    simulated: true,
  };
}

type ChatMessage = { role: string; content: unknown };

function messages(model: ScenarioModel, index: number): ChatMessage[] {
  const body = model.requests[index]?.body as
    | { messages: ChatMessage[] }
    | undefined;
  return body?.messages ?? [];
}

const systemPrompt = (model: ScenarioModel) =>
  JSON.stringify(messages(model, 0)[0]?.content);

function probe(model: ScenarioModel) {
  const text = messages(model, 0)[0]?.content;
  const match = String(text).match(/PROBE (\{.*\})/);
  if (!match?.[1]) throw new Error("the probe extension did not report");
  return JSON.parse(match[1]);
}

const reviewScenario: Scenario = {
  replies: [
    { toolCalls: [{ name: "get_diff", args: {} }] },
    {
      toolCalls: [
        {
          name: "submit_finding",
          args: {
            severity: "high",
            title: "Finding",
            category: "correctness",
            path: "src/app.ts",
            startLine: 2,
            endLine: 2,
            side: "new",
            message: "Off by one: `<=` runs n + 1 times.",
            suggestion: "  for (let i = 0; i < n; i++) {}",
          },
        },
        {
          name: "resolve_finding",
          args: { findingId: "f-1", status: "fixed" },
        },
      ],
      usage: {
        prompt_tokens: 500,
        completion_tokens: 40,
        prompt_tokens_details: { cached_tokens: 300 },
      },
    },
    { text: "Review done." },
    { text: "Adds a counting loop to `count`." },
  ],
};

const quickScenario: Scenario = {
  replies: [{ text: "done" }, { text: "walkthrough" }],
};

describe("a Run through the runner container", () => {
  it("yields the same report as the child-process engine, and the worker can remove its Run directory", async () => {
    const local = await scenarioModel(reviewScenario, false);
    const localRun = makeRunDir();
    cleanups.push(() => rmSync(localRun.dir, { recursive: true, force: true }));
    const remote = await scenarioModel(reviewScenario);
    const remoteRun = await makeSharedRunDir(runs);

    const expected = await runEngine({
      start: startFor(localRun.dir, local),
      connect: childProcess(local.env),
    });
    const actual = await runEngine({
      start: startFor(remoteRun.dir, remote),
      connect: throughRunner,
    });

    expect(expected).toMatchObject({
      ok: true,
      value: { stopReason: "completed", findings: [{ severity: "high" }] },
    });
    expect(actual).toEqual(expected);
    expect(existsSync(join(remoteRun.agent, "models.json"))).toBe(true);
    await rm(remoteRun.dir, { recursive: true });
  });

  it("keeps the file tools confined inside the container", async () => {
    const run = await sharedRunDir();
    const model = await scenarioModel({
      replies: [
        {
          toolCalls: [
            ...[
              "src/app.ts",
              join(profile.base, "skills", "profile-skill", "SKILL.md"),
              "/proc/self/environ",
              "/etc/passwd",
              "/var/run/secrets/kubernetes.io/serviceaccount/token",
              "/repos",
              "../snapshot/snapshot.json",
              "link-agent/models.json",
              "link-environ",
              join(run.agent, "models.json"),
            ].map((path) => ({ name: "read", args: { path } })),
            { name: "grep", args: { pattern: "KEY", path: "/proc/self" } },
            { name: "find", args: { pattern: "*.json", path: ".." } },
            { name: "ls", args: { path: "/" } },
          ],
        },
        { text: "done" },
        { text: "walkthrough" },
      ],
    });
    symlinkSync(run.agent, join(run.repo, "link-agent"));
    symlinkSync("/proc/self/environ", join(run.repo, "link-environ"));
    rmSync(join(run.context, "AGENTS.md"));
    symlinkSync("/proc/self/environ", join(run.context, "AGENTS.md"));
    writeFile(
      join(run.context, "skills", "environ-skill", "SKILL.md"),
      skill("environ-skill", "body"),
    );
    symlinkSync(
      "/proc/self/environ",
      join(run.context, "skills", "environ-skill", "notes.md"),
    );

    const result = await runEngine({
      start: startFor(run.dir, model, [profile.base]),
      connect: throughRunner,
    });

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "completed" },
    });
    const results = messages(model, 1)
      .filter((message) => message.role === "tool")
      .map((message) => JSON.stringify(message.content));
    expect(results).toHaveLength(13);
    const [repoFile, profileSkill, ...denied] = results;
    expect(repoFile).toContain("i <= n");
    expect(profileSkill).toContain("Profile skill body.");
    for (const text of denied)
      expect(text).toContain("Path not allowed or not found");
    const everything = [...results, systemPrompt(model)].join("\n");
    expect(everything).not.toMatch(
      /root:|sk-other-model|extension-secret|service-account-token|CRUNCH_IT_SCENARIO_KEY|environ-skill/,
    );
  });

  it("gives the engine only the variables the Run names, cannot write to the profile, and the next Run starts clean", async () => {
    const reports = [];
    for (let i = 0; i < 2; i++) {
      const run = await sharedRunDir();
      const model = await scenarioModel(quickScenario);
      const result = await runEngine({
        start: startFor(run.dir, model, [profile.probe]),
        connect: throughRunner,
      });
      expect(result).toMatchObject({
        ok: true,
        value: { stopReason: "completed" },
      });
      reports.push(probe(model));
    }

    const clean = {
      loads: 1,
      carried: "none",
      env: [
        "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
        "CRUNCH_IT_SCENARIO_KEY",
        "HOME",
        "PATH",
        "PI_CODING_AGENT_DIR",
        "PI_OFFLINE",
        "TMPDIR",
      ],
      write: expect.stringMatching(/^(EROFS|EACCES)$/),
    };
    expect(reports).toEqual([clean, clean]);
  });
});

type Stop = "cancel" | "close" | "watchdog";

async function startHungRun() {
  const run = await sharedRunDir();
  const model = await scenarioModel({
    replies: [{ text: "never sent", delayMs: 120_000 }],
  });
  const connection = relay();
  const events: { type: string; message?: string }[] = [];
  const closed = new Promise<void>((resolve) => {
    if (!connection.stdout) throw new Error("relay has no stdout");
    const lines = createInterface({ input: connection.stdout });
    lines.on("line", (line) => events.push(JSON.parse(line)));
    lines.on("close", resolve);
  });
  connection.stdin?.write(
    `${JSON.stringify(startFor(run.dir, model, [profile.probe]))}\n`,
  );
  await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
    timeout: 20_000,
  });
  return { model, connection, events, closed };
}

describe("the supervisor", () => {
  it.each<[Stop]>([["cancel"], ["close"], ["watchdog"]])(
    "kills a hung engine on %s, and the next Run starts clean",
    async (stop) => {
      const hung = await startHungRun();

      if (stop === "cancel")
        hung.connection.stdin?.write('{"version":1,"type":"cancel"}\n');
      if (stop === "close") hung.connection.stdin?.end();

      await vi.waitFor(
        () => expect(hung.model.requests[0]?.closed).toBe(true),
        { timeout: stop === "watchdog" ? 20_000 : 5_000, interval: 200 },
      );
      if (stop !== "close") {
        await hung.closed;
        expect(hung.events).toEqual(
          stop === "watchdog"
            ? [
                expect.objectContaining({
                  type: "end",
                  message: expect.stringContaining("watchdog"),
                }),
              ]
            : [],
        );
      }

      const run = await sharedRunDir();
      const model = await scenarioModel(quickScenario);
      const next = await runEngine({
        start: startFor(run.dir, model, [profile.probe]),
        connect: throughRunner,
      });
      expect(next).toMatchObject({
        ok: true,
        value: { stopReason: "completed" },
      });
      expect(probe(model)).toMatchObject({ loads: 1, carried: "none" });
    },
  );
});

const surroundings = `
import { existsSync } from "node:fs";
const paths = ["/repos", "/var/run/secrets/kubernetes.io/serviceaccount/token"];
console.log(JSON.stringify({
  env: Object.keys(process.env).sort(),
  visible: paths.filter((path) => existsSync(path)),
}));
`;

const postgresLogin = (url: string) => `
import postgres from "postgres";
const sql = postgres(${JSON.stringify(url)}, { connect_timeout: 5, max: 1 });
try {
  await sql\`select 1\`;
  console.log(JSON.stringify("connected"));
} catch (error) {
  console.log(JSON.stringify(error.code ?? error.message));
} finally {
  await sql.end({ timeout: 1 });
}
`;

describe("the runner container", () => {
  it("holds no Forge token, database URL or service account token, and cannot see the repo cache", async () => {
    const worker = await inContainer("worker", surroundings);
    const runner = await inContainer("runner", surroundings);

    expect(worker).toMatchObject({
      env: expect.arrayContaining(["DATABASE_URL", "GITLAB_BOT_TOKEN"]),
      visible: [
        "/repos",
        "/var/run/secrets/kubernetes.io/serviceaccount/token",
      ],
    });
    expect(runner.visible).toEqual([]);
    expect(runner.env).not.toContain("DATABASE_URL");
    expect(runner.env.filter((name: string) => /TOKEN/.test(name))).toEqual([]);
  });

  it("reaches Postgres on the pod network but cannot log in", async () => {
    expect(
      await inContainer(
        "worker",
        postgresLogin("postgres://crunch:crunch@postgres:5432/crunch"),
      ),
    ).toBe("connected");
    expect(
      await inContainer(
        "runner",
        postgresLogin("postgres://crunch@postgres:5432/crunch"),
      ),
    ).toBe("28P01");
  });
});
