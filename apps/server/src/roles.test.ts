import type { ChildProcess } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deriveSigningToken, signWebhook } from "@crunch-it/core";
import postgres from "postgres";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { stopAll } from "./roles.ts";
import { runCli, startCli } from "./test-support/cli.ts";
import {
  createMigratedTestDatabase,
  createTestDatabase,
} from "./test-support/database.ts";
import {
  extensionPackage,
  startNpmRegistry,
} from "./test-support/npm-registry.ts";
import { specRows } from "./test-support/profile.ts";
import { seedProject } from "./test-support/project.ts";

const running: ChildProcess[] = [];

afterEach(() => {
  for (const child of running.splice(0)) child.kill();
});

function listeningPort(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/listening on port (\d+)/);
      if (match?.[1]) resolve(Number(match[1]));
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk;
    });
    child.on("exit", (code) => reject(new Error(`exited ${code}: ${output}`)));
  });
}

function exchange(socketPath: string, message: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    let received = "";
    const socket = connect(socketPath, () => socket.write(message));
    socket.on("data", (chunk) => {
      received += chunk;
    });
    socket.on("error", reject);
    socket.on("close", () =>
      resolve(
        received
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      ),
    );
  });
}

async function startRole(role: string, env: Record<string, string>) {
  const child = startCli([role], { CRUNCH_IT_PORT: "0", ...env });
  running.push(child);
  const port = await listeningPort(child);
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  return { status: response.status, body: await response.json() };
}

describe("role health endpoint", () => {
  it("runner starts without any database setting", async () => {
    const root = await mkdtemp(join(tmpdir(), "crunch-it-ipc-"));
    expect(
      await startRole("runner", {
        CRUNCH_IT_RUNNER_SOCKET: join(root, "runner.sock"),
      }),
    ).toEqual({
      status: 200,
      body: { status: "ok", role: "runner" },
    });
    await rm(root, { recursive: true, force: true });
  });

  it.each(["api", "worker", "builder"])(
    "%s connects to Postgres",
    async (role) => {
      const databaseUrl = await createTestDatabase();
      expect(await startRole(role, { DATABASE_URL: databaseUrl })).toEqual({
        status: 200,
        body: { status: "ok", role, database: "ok" },
      });
    },
  );

  it("worker removes Run directories left by a crashed pod before it serves", async () => {
    const root = await mkdtemp(join(tmpdir(), "crunch-it-runs-"));
    const leftover = join(root, "runs", "crashed-run", "repo");
    await mkdir(leftover, { recursive: true });

    const started = await startRole("worker", {
      DATABASE_URL: await createTestDatabase(),
      CRUNCH_IT_RUN_DIR: join(root, "runs"),
      CRUNCH_IT_REPO_CACHE_DIR: join(root, "cache"),
    });

    expect(started.status).toBe(200);
    expect(await readdir(join(root, "runs"))).toEqual([]);
    await rm(root, { recursive: true, force: true });
  });

  it("a database role fails at start when Postgres is unreachable", async () => {
    const result = await runCli(["api"], {
      DATABASE_URL: "postgres://crunch:crunch@127.0.0.1:1/crunch",
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("cannot connect to Postgres");
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        resolve(typeof address === "object" && address ? address.port : 0),
      );
    });
  });
}

describe("metrics endpoint", () => {
  it.each(["api", "all"])(
    "%s refuses to start with metricsPort on its listen port",
    async (role) => {
      const result = await runCli([role], {
        DATABASE_URL: "postgres://crunch:crunch@127.0.0.1:1/crunch",
        CRUNCH_IT_METRICS_PORT: "8080",
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("metricsPort:");
    },
  );

  it("api serves /metrics on its own port only", async () => {
    const databaseUrl = await createMigratedTestDatabase();
    const metricsPort = await freePort();
    const child = startCli(["api"], {
      DATABASE_URL: databaseUrl,
      CRUNCH_IT_PORT: "0",
      CRUNCH_IT_METRICS_PORT: String(metricsPort),
    });
    running.push(child);
    const port = await listeningPort(child);

    const metrics = await fetch(`http://127.0.0.1:${metricsPort}/metrics`);
    expect(metrics.status).toBe(200);
    expect(await metrics.text()).toContain("# TYPE crunch_it_runs gauge");
    expect((await fetch(`http://127.0.0.1:${port}/metrics`)).status).toBe(404);
  });
});

async function startWebhookApi(databaseUrl: string, sql: postgres.Sql) {
  const { forgeInstanceId, projectId } = await seedProject(sql, {});
  const configPath = join(
    await mkdtemp(join(tmpdir(), "crunch-it-")),
    "host.yaml",
  );
  await writeFile(
    configPath,
    [
      "forges:",
      "  - baseUrl: http://127.0.0.1:1",
      "    credentials: { bot: { tokenEnv: BOT_TOKEN } }",
      "    projects: [{ project: acme/app, credential: bot }]",
    ].join("\n"),
  );
  const secret = "a-master-secret-of-at-least-32-chars";
  const child = startCli(["api"], {
    CRUNCH_IT_PORT: "0",
    CRUNCH_IT_CONFIG: configPath,
    DATABASE_URL: databaseUrl,
    CRUNCH_IT_WEBHOOK_SECRET: secret,
  });
  running.push(child);
  const port = await listeningPort(child);

  const body = await readFile(
    new URL(
      "./test-support/gitlab/fixtures/merge-request-open.json",
      import.meta.url,
    ),
    "utf8",
  );
  const timestamp = Math.floor(Date.now() / 1000);
  const token = deriveSigningToken(
    { secret, version: 1 },
    { forgeInstanceId, projectId },
  );
  const deliver = () =>
    fetch(`http://127.0.0.1:${port}/webhooks/${projectId}`, {
      method: "POST",
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signWebhook(token, {
          id: "msg_1",
          timestamp,
          body,
        }),
      },
      body,
    });
  return { child, deliver };
}

describe("stopping a role", () => {
  it("runs the later stops when an earlier one fails", async () => {
    const stopped: string[] = [];

    await stopAll([
      async () => {
        throw new Error("onboarding client");
      },
      async () => {
        stopped.push("server");
      },
    ]);

    expect(stopped).toEqual(["server"]);
  });
});

describe("api role webhook ingress", () => {
  it("stores a valid event with GitLab and the worker unreachable", async () => {
    const databaseUrl = await createMigratedTestDatabase();
    const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    const { deliver } = await startWebhookApi(databaseUrl, sql);

    const response = await deliver();

    expect(response.status).toBe(200);
    expect(await sql`select delivery_id as "deliveryId" from event`).toEqual([
      { deliveryId: "msg_1" },
    ]);
    await sql.end();
  });

  it("answers a webhook in flight at SIGTERM before it exits", async () => {
    const databaseUrl = await createMigratedTestDatabase();
    const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
    onTestFinished(() => sql.end());
    const { child, deliver } = await startWebhookApi(databaseUrl, sql);
    const exited = new Promise((resolve) => child.on("exit", resolve));

    let delivery: ReturnType<typeof deliver> | undefined;
    await sql.begin(async (tx) => {
      await tx`lock table event in access exclusive mode`;
      delivery = deliver();
      delivery.catch(() => {});
      await expect
        .poll(
          () => sql`
            select 1 as waiting from pg_locks
            where relation = 'event'::regclass and not granted`,
          { timeout: 5000 },
        )
        .toEqual([{ waiting: 1 }]);
      child.kill("SIGTERM");
      // Without a graceful stop the process exits here, with the webhook unanswered.
      await Promise.race([exited, sleep(500)]);
    });

    expect((await delivery)?.status).toBe(200);
    expect(await exited).toBe(0);
    expect(await sql`select delivery_id as "deliveryId" from event`).toEqual([
      { deliveryId: "msg_1" },
    ]);
  });
});

describe.each(["builder", "all"])("%s role", (role) => {
  it("seeds the spec from the host config on first start and builds it", async () => {
    const databaseUrl = await createMigratedTestDatabase();
    const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    const registry = await startNpmRegistry([
      extensionPackage("crunch-tools", "1.0.0", "fixture_tool"),
    ]);
    const configPath = join(
      await mkdtemp(join(tmpdir(), "crunch-it-")),
      "host.yaml",
    );
    await writeFile(
      configPath,
      "profile:\n  packages: [npm:crunch-tools@1.0.0]\n",
    );

    await startRole(role, {
      CRUNCH_IT_MODE: "development",
      CRUNCH_IT_CONFIG: configPath,
      DATABASE_URL: databaseUrl,
      npm_config_registry: registry.url,
    });

    await expect
      .poll(() => specRows(sql), { timeout: 30_000 })
      .toEqual([
        expect.objectContaining({
          status: "ready",
          active: true,
          author: "host config",
        }),
      ]);
    await registry.close();
    await sql.end();
  }, 60_000);
});

describe("runner control socket", () => {
  it("answers a start message it cannot accept with an error end event", async () => {
    const root = await mkdtemp(join(tmpdir(), "crunch-it-ipc-"));
    const socketPath = join(root, "runner.sock");
    await startRole("runner", { CRUNCH_IT_RUNNER_SOCKET: socketPath });

    const replies = await exchange(socketPath, '{"type":"start"}\n');

    expect(replies).toEqual([
      {
        version: 1,
        type: "end",
        stopReason: "error",
        message: expect.stringContaining("invalid start message"),
      },
    ]);
    await rm(root, { recursive: true, force: true });
  });
});

describe("worker loop", () => {
  it.each(["worker", "all"])(
    "%s claims a due Run, reads the Forge before it starts and exits on SIGTERM",
    async (role) => {
      const databaseUrl = await createMigratedTestDatabase();
      const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
      const { projectId } = await seedProject(sql, {});
      const [changeRequest] = await sql<{ id: string }[]>`
        insert into change_request (project_id, iid, head_sha, state, draft)
        values (${projectId}, 1, 'sha-1', 'opened', false) returning id`;
      await sql`
        insert into run (change_request_id, project_path, kind, not_before, max_wait_at)
        values (${changeRequest?.id ?? 0}, 'group/app', 'review', now(), now())`;

      const child = startCli([role], {
        CRUNCH_IT_PORT: "0",
        DATABASE_URL: databaseUrl,
      });
      running.push(child);
      await listeningPort(child);

      await expect
        .poll(() => sql`select state, error from run`, { timeout: 5000 })
        .toEqual([
          {
            state: "retry_wait",
            error: "environment variable BOT_TOKEN is not set",
          },
        ]);
      const exited = new Promise((resolve) => child.on("exit", resolve));
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
      await sql.end();
    },
  );
});
