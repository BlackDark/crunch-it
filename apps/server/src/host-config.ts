import { readFile } from "node:fs/promises";
import {
  type HostConfig,
  hostConfigSchema,
  type Result,
} from "@crunch-it/core";
import { parse } from "yaml";
import type { z } from "zod";

const keysByEnvName = {
  DATABASE_URL: "databaseUrl",
  CRUNCH_IT_MODE: "mode",
  CRUNCH_IT_PORT: "port",
  CRUNCH_IT_METRICS_PORT: "metricsPort",
  CRUNCH_IT_PUBLIC_URL: "publicUrl",
  CRUNCH_IT_WEBHOOK_SECRET: "webhookSecret",
  CRUNCH_IT_WEBHOOK_SECRET_VERSION: "webhookSecretVersion",
  CRUNCH_IT_WEBHOOK_PREVIOUS_SECRET: "webhookPreviousSecret",
  CRUNCH_IT_AUTH_SECRET: "authSecret",
  CRUNCH_IT_WEB_DIR: "webDir",
  CRUNCH_IT_REPO_CACHE_DIR: "repoCacheDir",
  CRUNCH_IT_REPO_CACHE_MAX_AGE_DAYS: "repoCacheMaxAgeDays",
  CRUNCH_IT_REPO_CACHE_MAX_SIZE_GB: "repoCacheMaxSizeGb",
  CRUNCH_IT_REPO_CACHE_SWEEP_MINUTES: "repoCacheSweepMinutes",
  CRUNCH_IT_RUN_DIR: "runDir",
  CRUNCH_IT_SCENARIO_FILE: "scenarioFile",
  CRUNCH_IT_RUNNER_SOCKET: "runnerSocket",
  CRUNCH_IT_RUNNER_WATCHDOG_SECONDS: "runnerWatchdogSeconds",
} as const;

function fromEnv(env: NodeJS.ProcessEnv) {
  return Object.fromEntries(
    Object.entries(keysByEnvName)
      .filter(([name]) => env[name] !== undefined && env[name] !== "")
      .map(([name, key]) => [key, env[name]]),
  );
}

async function readConfigFile(path: string): Promise<Result<object>> {
  try {
    const content: unknown = parse(await readFile(path, "utf8"));
    if (content === null || content === undefined)
      return { ok: true, value: {} };
    if (typeof content !== "object" || Array.isArray(content)) {
      return { ok: false, error: `host config ${path} must be a YAML mapping` };
    }
    return { ok: true, value: content };
  } catch (error) {
    return {
      ok: false,
      error: `cannot read host config ${path}: ${(error as Error).message}`,
    };
  }
}

function describeIssues(error: z.ZodError) {
  const lines = error.issues.map(
    (issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`,
  );
  return ["invalid host config:", ...lines].join("\n");
}

export async function loadHostConfig(
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<Result<HostConfig>> {
  const path = env.CRUNCH_IT_CONFIG;
  const file = path
    ? await readConfigFile(path)
    : { ok: true as const, value: {} };
  if (!file.ok) return file;
  const parsed = hostConfigSchema.safeParse({
    ...file.value,
    ...fromEnv(env),
    command,
  });
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: describeIssues(parsed.error) };
}
