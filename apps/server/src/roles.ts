import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import {
  defaultPorts,
  type HostConfig,
  type Result,
  type Role,
  type WebhookKeyring,
} from "@crunch-it/core";
import type { Hono } from "hono";
import { connect, isReachable, type Sql } from "./db/client.ts";
import { loadScenario, startScenarioModel } from "./engine/scenario-model.ts";
import { healthApp } from "./health.ts";
import { webhookApp } from "./ingress/webhook-route.ts";
import { metricsApp } from "./metrics/metrics.ts";
import { startNoteWorker } from "./notes/note-worker.ts";
import {
  type OnboardingReport,
  syncAllowList,
} from "./onboarding/onboarding.ts";
import { startBuilder } from "./profile/builder.ts";
import {
  createProfileStore,
  type ProfileStore,
} from "./profile/profile-store.ts";
import { gitlabLiveState } from "./publishing/forge-context.ts";
import { reviewExecution } from "./publishing/review-execution.ts";
import { cleanupExecution, runNotices } from "./publishing/run-notices.ts";
import { createRepoCache, type RepoCache } from "./repo-cache/repo-cache.ts";
import { startSupervisor } from "./runner/supervisor.ts";
import { createScheduler } from "./scheduling/scheduler.ts";
import { type RunExecution, startWorker } from "./scheduling/worker.ts";
import { webApi } from "./web/api.ts";
import { signInForges, webAuth } from "./web/auth.ts";
import { webStatic } from "./web/static.ts";

const onboardingIntervalMs = 10 * 60 * 1000;

function startOnboarding(sql: Sql, config: HostConfig) {
  // The worker cannot read hooks with a Developer role, so it only says where a hand-registered one must point, once per Project.
  // Keyed by URL: it carries the Project's id, where a path can repeat across Forges.
  const logged = new Set<string>();
  const logManualHooks = (hooks: OnboardingReport["manualHooks"]) => {
    for (const { path, url, refusal } of hooks) {
      if (logged.has(url)) continue;
      logged.add(url);
      if (refusal !== undefined)
        console.error(
          `onboarding: ${path}: ${refusal}; not retried until the worker restarts`,
        );
      console.log(
        `onboarding: ${path} expects a webhook registered by hand at ${url}; \`crunch-it webhook token ${path}\` prints its settings`,
      );
    }
  };
  const refusedHooks = new Map<number, string>();
  const sync = async () => {
    try {
      const report = await syncAllowList({
        sql,
        config,
        env: process.env,
        refusedHooks,
      });
      for (const error of report.errors) console.error(`onboarding: ${error}`);
      logManualHooks(report.manualHooks);
    } catch (error) {
      console.error(`onboarding: ${(error as Error).message}`);
    }
  };
  void sync();
  setInterval(sync, onboardingIntervalMs).unref();
}

const day = 24 * 60 * 60 * 1000;

function repoCacheFor(config: HostConfig) {
  return createRepoCache({
    cacheDir: config.repoCacheDir,
    runDir: config.runDir,
    maxAgeMs: config.repoCacheMaxAgeDays * day,
    maxSizeBytes: config.repoCacheMaxSizeGb * 1024 ** 3,
  });
}

function profileLimits(config: HostConfig) {
  return {
    maxTarballBytes: config.profileMaxTarballMb * 1024 ** 2,
    maxUnpackedBytes: config.profileMaxUnpackedMb * 1024 ** 2,
  };
}

async function startSweeps(
  repoCache: RepoCache,
  profiles: ProfileStore,
  config: HostConfig,
) {
  const sweep = async () => {
    try {
      await repoCache.sweep();
    } catch (error) {
      console.error(`repo cache sweep: ${(error as Error).message}`);
    }
    try {
      await profiles.sweep();
    } catch (error) {
      console.error(`profile sweep: ${(error as Error).message}`);
    }
  };
  await sweep();
  setInterval(sweep, config.repoCacheSweepMinutes * 60 * 1000).unref();
}

const replyMaxTokens = 200_000;

function engineCaps(budgets: HostConfig["budgets"]) {
  return {
    review: { maxTurns: 50, maxTokens: budgets.maxTokens },
    reply: {
      maxTurns: 8,
      maxTokens: Math.min(replyMaxTokens, budgets.maxTokens),
    },
  };
}

async function engineModels(config: HostConfig) {
  if (config.scenarioFile !== undefined) {
    const scenario = await loadScenario(config.scenarioFile);
    if (!scenario.ok) return scenario;
    const model = await startScenarioModel(scenario.value);
    return {
      ok: true as const,
      value: {
        models: { ...model.models, fallback: model.fallback },
        env: model.env,
        simulated: true,
      },
    };
  }
  if (config.models !== undefined) {
    return {
      ok: true as const,
      value: { models: config.models, env: process.env, simulated: false },
    };
  }
  return {
    ok: false as const,
    error: "no models configured: set models or scenarioFile",
  };
}

async function runExecution(
  sql: Sql,
  config: HostConfig,
  repoCache: RepoCache,
  profiles: ProfileStore,
): Promise<RunExecution> {
  const models = await engineModels(config);
  const execution = models.ok
    ? reviewExecution({
        sql,
        repoCache,
        forge: { env: process.env },
        host: config,
        mode: config.mode,
        runnerSocket: config.runnerSocket,
        caps: engineCaps(config.budgets),
        prices: config.prices,
        profiles,
        ...models.value,
      })
    : models;
  if (execution.ok) return execution.value;
  console.error(`worker: Runs cannot execute: ${execution.error}`);
  return async () => ({ state: "failed", error: execution.error });
}

function webhookKeyring(config: HostConfig): WebhookKeyring | undefined {
  if (config.webhookSecret === undefined) return undefined;
  const version = config.webhookSecretVersion;
  return {
    current: { secret: config.webhookSecret, version },
    previous:
      config.webhookPreviousSecret === undefined
        ? undefined
        : { secret: config.webhookPreviousSecret, version: version - 1 },
  };
}

function listen(
  app: { fetch: Hono["fetch"] },
  port: number,
  doing = "listening",
) {
  const server = Bun.serve({ fetch: app.fetch, port });
  console.log(`${doing} on port ${server.port}`);
  return server;
}

/**
 * The web app's API when a Forge has an OAuth client, and its built files
 * when `webDir` is set. Returns how to close the API's own Postgres client.
 */
async function startWeb(
  app: Hono,
  config: HostConfig,
): Promise<Result<() => Promise<void>>> {
  let stop = async () => {};
  if (signInForges(config).length > 0 && config.databaseUrl !== undefined) {
    // Each gets its own client: drizzle rewrites the JSON serializers of the one it wraps.
    const authSql = await connect(config.databaseUrl, 4);
    if (!authSql.ok) return authSql;
    const sql = await connect(config.databaseUrl, 4);
    if (!sql.ok) {
      await authSql.value.end({ timeout: 0 });
      return sql;
    }
    stop = async () => {
      await authSql.value.end();
      await sql.value.end();
    };
    app.route(
      "/",
      webApi({
        sql: sql.value,
        auth: webAuth({ sql: authSql.value, host: config, env: process.env }),
        host: config,
        forge: { env: process.env },
      }),
    );
  }
  if (config.webDir !== undefined) app.route("/", webStatic(config.webDir));
  return { ok: true, value: stop };
}

export type StartedRole = { stop(): Promise<void> };

/** Runs every stop in order; one that fails does not keep the later ones from running. */
export async function stopAll(stops: (() => Promise<void>)[]) {
  for (const stop of stops) {
    try {
      await stop();
    } catch (error) {
      console.error(`shutdown: ${(error as Error).message}`);
    }
  }
}

// A process running as PID 1 in a container has no default SIGTERM handler.
export function stopOnSignals(stops: (() => Promise<void>)[]) {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, async () => {
      await stopAll(stops);
      process.exit(0);
    });
  }
}

export async function startRole(
  role: Role,
  config: HostConfig,
): Promise<Result<StartedRole>> {
  const port = config.port ?? defaultPorts[role];
  const stops: (() => Promise<void>)[] = [];
  const started = {
    ok: true as const,
    value: {
      stop: () => stopAll(stops),
    },
  };
  if (role === "runner") {
    // The worker runs as another user and reaches the socket and the Run
    // directory only through the shared group (the pod's fsGroup).
    process.umask(0o007);
    const supervisor = await startSupervisor({
      socketPath: config.runnerSocket ?? "",
      runDir: config.runDir,
      env: process.env,
      watchdogMs: config.runnerWatchdogSeconds * 1000,
    });
    if (!supervisor.ok) return supervisor;
    stops.push(() => supervisor.value.close());
    listen(healthApp(role), port);
    return started;
  }
  if (config.databaseUrl === undefined) {
    return { ok: false, error: `databaseUrl: required for ${role}` };
  }
  const sql = await connect(config.databaseUrl);
  if (!sql.ok) return sql;
  if (role === "worker" || role === "all") {
    const repoCache = repoCacheFor(config);
    const profiles = createProfileStore({
      sql: sql.value,
      dir: config.profileDir,
      limits: profileLimits(config),
    });
    await startSweeps(repoCache, profiles, config);
    // drizzle rewrites the JSON serializers of the client it wraps, which breaks sql.json on a shared one.
    const onboardingSql = await connect(config.databaseUrl, 2);
    if (!onboardingSql.ok) return onboardingSql;
    stops.push(() => onboardingSql.value.end());
    startOnboarding(onboardingSql.value, config);
    const notices = {
      sql: sql.value,
      forge: { env: process.env },
      simulated: config.scenarioFile !== undefined,
    };
    const owner = `${hostname()}:${process.pid}:${randomUUID()}`;
    const notes = startNoteWorker({
      sql: sql.value,
      owner,
      forge: { env: process.env },
      scheduler: createScheduler(),
      host: config,
    });
    const worker = startWorker({
      sql: sql.value,
      owner,
      readLiveState: gitlabLiveState(sql.value, { env: process.env }),
      execute: await runExecution(sql.value, config, repoCache, profiles),
      cleanup: cleanupExecution(notices),
      onRunNotice: runNotices(notices),
      onShutdown: () => notes.stop(),
    });
    stops.push(() => worker.stop());
  }
  if (role === "builder" || role === "all") {
    const builder = startBuilder({
      sql: sql.value,
      owner: `${hostname()}:${process.pid}:${randomUUID()}`,
      env: process.env,
      seed: config.profile,
      limits: profileLimits(config),
      keep: config.profileKeep,
      leaseMs: 60_000,
    });
    stops.push(() => builder.stop());
  }
  const app = healthApp(role, () => isReachable(sql.value));
  const keyring = webhookKeyring(config);
  if ((role === "api" || role === "all") && keyring !== undefined) {
    app.route(
      "/",
      webhookApp({ sql: sql.value, keyring, scheduler: createScheduler() }),
    );
  }
  let closeWeb = async () => {};
  if (role === "api" || role === "all") {
    const web = await startWeb(app, config);
    if (!web.ok) return web;
    closeWeb = web.value;
  }
  if ((role === "api" || role === "all") && config.metricsPort !== undefined)
    listen(
      metricsApp(sql.value, { projectLabels: config.metricsProjectLabels }),
      config.metricsPort,
      "serving metrics",
    );
  const server = listen(app, port);
  // Answers the requests in flight: GitLab does not send a failed webhook again.
  stops.push(() => server.stop(), closeWeb);
  return started;
}
