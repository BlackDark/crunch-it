import { describe, expect, it } from "vitest";
import { hostConfigSchema } from "./index.ts";

const databaseUrl = "postgres://crunch:crunch@localhost:5432/crunch";
const runner = { command: "runner", runnerSocket: "/ipc/runner.sock" };

function issuesFor(input: unknown) {
  const result = hostConfigSchema.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.path.join("."));
}

describe("host config per role", () => {
  it.each(["api", "worker", "builder", "all", "migrate"])(
    "%s requires databaseUrl",
    (command) => {
      expect(issuesFor({ command })).toEqual(["databaseUrl"]);
      expect(issuesFor({ command, databaseUrl })).toEqual([]);
    },
  );

  it("runner starts without databaseUrl", () => {
    expect(issuesFor({ ...runner })).toEqual([]);
  });

  it("runner requires its control socket path", () => {
    expect(issuesFor({ command: "runner" })).toEqual(["runnerSocket"]);
    expect(issuesFor({ ...runner, runnerSocket: "runner.sock" })).toEqual([
      "runnerSocket",
    ]);
  });

  it("runner rejects databaseUrl in production mode, the default", () => {
    expect(issuesFor({ ...runner, databaseUrl })).toEqual(["databaseUrl"]);
    expect(issuesFor({ ...runner, databaseUrl, mode: "production" })).toEqual([
      "databaseUrl",
    ]);
  });

  it("runner accepts databaseUrl in development mode", () => {
    expect(issuesFor({ ...runner, databaseUrl, mode: "development" })).toEqual(
      [],
    );
  });

  it("rejects unknown keys", () => {
    expect(issuesFor({ ...runner, databseUrl: databaseUrl })).toEqual([""]);
  });
});

describe("host config models", () => {
  const model = {
    baseUrl: "https://models.example.com/v1",
    model: "m",
    apiKeyEnv: "MODEL_KEY",
  };

  it("accepts review and summary models", () => {
    expect(
      issuesFor({
        command: "worker",
        databaseUrl,
        models: { review: model, summary: model },
      }),
    ).toEqual([]);
  });

  it("accepts a fallback role and a named provider", () => {
    expect(
      issuesFor({
        command: "worker",
        databaseUrl,
        models: {
          review: { provider: "anthropic", model: "claude", apiKeyEnv: "AK" },
          summary: model,
          fallback: { provider: "deepseek", model: "d", apiKeyEnv: "DK" },
        },
      }),
    ).toEqual([]);
  });

  it("rejects roles that give one named provider different keys or URLs", () => {
    const named = { provider: "deepseek", model: "d", apiKeyEnv: "DK" };
    expect(
      issuesFor({
        command: "worker",
        databaseUrl,
        models: {
          review: named,
          summary: { ...named, apiKeyEnv: "OTHER" },
          fallback: { ...named, baseUrl: "https://proxy.example.com/v1" },
        },
      }),
    ).toEqual(["models.summary", "models.fallback"]);
  });

  it("takes a price table keyed by model name, in USD per million tokens", () => {
    const price = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
    expect(
      issuesFor({ command: "worker", databaseUrl, prices: { m: price } }),
    ).toEqual([]);
    expect(
      issuesFor({
        command: "worker",
        databaseUrl,
        prices: { m: { ...price, input: -1 } },
      }),
    ).toEqual(["prices.m.input"]);
  });

  it("allows a scenario file in development mode only", () => {
    const scenarioFile = "/srv/scenario.yaml";
    expect(issuesFor({ command: "all", databaseUrl, scenarioFile })).toEqual([
      "scenarioFile",
    ]);
    expect(
      issuesFor({
        command: "all",
        databaseUrl,
        scenarioFile,
        mode: "development",
      }),
    ).toEqual([]);
  });
});

describe("host config allow-list", () => {
  const webhookSecret = "a".repeat(32);
  const forge = {
    baseUrl: "https://gitlab.example.com",
    credentials: { bot: { tokenEnv: "GITLAB_BOT_TOKEN" } },
    projects: [{ project: "team/app", credential: "bot" }],
  };

  it("needs the webhook master secret and public URL to register webhooks", () => {
    expect(
      issuesFor({ command: "worker", databaseUrl, forges: [forge] }),
    ).toEqual(["webhookSecret", "publicUrl"]);
    expect(
      issuesFor({
        command: "worker",
        databaseUrl,
        webhookSecret,
        publicUrl: "https://crunch-it.example.com",
        forges: [forge],
      }),
    ).toEqual([]);
  });

  it("needs no public URL when no entry registers a webhook", () => {
    const manual = {
      ...forge,
      projects: [{ ...forge.projects[0], registerWebhook: false }],
    };
    expect(
      issuesFor({
        command: "worker",
        databaseUrl,
        webhookSecret,
        forges: [manual],
      }),
    ).toEqual([]);
  });

  it("rejects an entry naming an unknown credential", () => {
    const broken = {
      ...forge,
      groups: [
        { group: "team", credential: "bot", discoveryCredential: "reader" },
      ],
    };
    expect(
      issuesFor({
        command: "webhook",
        databaseUrl,
        webhookSecret,
        publicUrl: "https://crunch-it.example.com",
        forges: [broken],
      }),
    ).toEqual(["forges.0.groups.0"]);
  });

  it("keeps the previous secret only for a key version after the first", () => {
    const base = { command: "api", databaseUrl, webhookSecret };
    const previous = { webhookPreviousSecret: "b".repeat(32) };
    expect(issuesFor({ ...base, ...previous })).toEqual([
      "webhookSecretVersion",
    ]);
    expect(
      issuesFor({ ...base, ...previous, webhookSecretVersion: 2 }),
    ).toEqual([]);
  });
});

describe("host config repo cache", () => {
  it("defaults to a 7 day and 20 GB limit with separate directories", () => {
    const config = hostConfigSchema.parse(runner);
    expect(config).toMatchObject({
      repoCacheMaxAgeDays: 7,
      repoCacheMaxSizeGb: 20,
      repoCacheSweepMinutes: 60,
    });
    expect(config.runDir).not.toBe(config.repoCacheDir);
  });

  it("rejects a Run directory root that overlaps the cache", () => {
    expect(
      issuesFor({ ...runner, repoCacheDir: "/data", runDir: "/data" }),
    ).toEqual(["runDir"]);
    expect(
      issuesFor({ ...runner, repoCacheDir: "/data/cache", runDir: "/data" }),
    ).toEqual(["runDir"]);
    expect(
      issuesFor({ ...runner, repoCacheDir: "/data", runDir: "/data/runs" }),
    ).toEqual(["runDir"]);
    expect(
      issuesFor({
        ...runner,
        repoCacheDir: "/data/cache",
        runDir: "/data/runs",
      }),
    ).toEqual([]);
  });

  it("rejects relative directories and non-positive limits", () => {
    expect(
      issuesFor({
        ...runner,
        repoCacheDir: "cache",
        repoCacheMaxAgeDays: 0,
        repoCacheMaxSizeGb: -1,
      }),
    ).toEqual(["repoCacheDir", "repoCacheMaxAgeDays", "repoCacheMaxSizeGb"]);
  });
});
