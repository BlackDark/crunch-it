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

  it("needs no public URL for a group that takes its events through a group webhook", () => {
    const grouped = {
      ...forge,
      projects: [],
      groups: [{ group: "team", credential: "bot", groupWebhook: true }],
    };
    expect(
      issuesFor({
        command: "worker",
        databaseUrl,
        webhookSecret,
        forges: [grouped],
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

describe("host config budgets", () => {
  it("defaults every cap and takes partial overrides", () => {
    expect(hostConfigSchema.parse(runner).budgets).toEqual({
      maxFiles: 300,
      maxLines: 20_000,
      maxBytes: 2_000_000,
      maxTokens: 1_000_000,
      maxCostUsd: 5,
      replyMaxTokens: 500_000,
      replyMaxTurns: 8,
      rawDiffMaxBytes: 52_428_800,
      dailyCostUsd: 50,
      dailyTokens: 50_000_000,
      hourlyRuns: 20,
      hourlyCostUsd: 20,
    });
    expect(
      hostConfigSchema.parse({ ...runner, budgets: { hourlyRuns: 2 } }).budgets,
    ).toMatchObject({ hourlyRuns: 2, maxFiles: 300 });
  });

  it("rejects unknown and non-positive caps", () => {
    expect(issuesFor({ ...runner, budgets: { hourlyRuns: 0 } })).toEqual([
      "budgets.hourlyRuns",
    ]);
    expect(issuesFor({ ...runner, budgets: { perWeek: 1 } })).toEqual([
      "budgets",
    ]);
  });

  it("takes monthly caps per Project, with no default", () => {
    expect(hostConfigSchema.parse(runner).budgets).not.toHaveProperty(
      "monthlyCostUsd",
    );
    expect(
      hostConfigSchema.parse({
        ...runner,
        budgets: { monthlyCostUsd: 300, monthlyTokens: 1_000_000 },
      }).budgets,
    ).toMatchObject({ monthlyCostUsd: 300, monthlyTokens: 1_000_000 });
  });

  const forge = (entries: object) => ({
    baseUrl: "https://gitlab.example.com",
    credentials: { bot: { tokenEnv: "GITLAB_BOT_TOKEN" } },
    ...entries,
  });
  const withForge = (entries: object) => ({
    command: "builder",
    databaseUrl,
    forges: [forge(entries)],
  });

  it("takes spend caps on a projects entry and on a groups entry with its subgroups", () => {
    const config = hostConfigSchema.parse(
      withForge({
        projects: [
          {
            project: "team/app",
            credential: "bot",
            registerWebhook: false,
            budgets: { dailyCostUsd: 80, monthlyTokens: 5 },
          },
        ],
        groups: [
          {
            group: "platform",
            credential: "bot",
            registerWebhook: false,
            includeSubgroups: true,
            budgets: {
              monthlyCostUsd: 500,
              subgroups: [{ group: "platform/backend", monthlyCostUsd: 200 }],
            },
          },
        ],
      }),
    );
    expect(config.forges[0]?.projects[0]?.budgets).toEqual({
      dailyCostUsd: 80,
      monthlyTokens: 5,
    });
    expect(config.forges[0]?.groups[0]?.budgets).toEqual({
      monthlyCostUsd: 500,
      subgroups: [{ group: "platform/backend", monthlyCostUsd: 200 }],
    });
  });

  it("rejects two forges entries for the same Forge", () => {
    expect(
      issuesFor({
        command: "builder",
        databaseUrl,
        forges: [
          forge({}),
          { ...forge({}), baseUrl: "https://gitlab.example.com//" },
        ],
      }),
    ).toEqual(["forges.1.baseUrl"]);
  });

  it("rejects a per-Run cap on an entry and a subgroup outside its group", () => {
    const group = (budgets: object) =>
      withForge({
        groups: [
          {
            group: "platform",
            credential: "bot",
            registerWebhook: false,
            budgets,
          },
        ],
      });
    expect(issuesFor(group({ maxCostUsd: 1 }))).toEqual([
      "forges.0.groups.0.budgets",
    ]);
    expect(
      issuesFor(
        group({ subgroups: [{ group: "platform-ops", dailyTokens: 1 }] }),
      ),
    ).toEqual(["forges.0.groups.0.budgets.subgroups.0.group"]);
    expect(
      issuesFor(group({ subgroups: [{ group: "Platform/Backend" }] })),
    ).toEqual([]);
    expect(issuesFor(group({ subgroups: [{ group: "platform" }] }))).toEqual([
      "forges.0.groups.0.budgets.subgroups.0.group",
    ]);
    expect(
      issuesFor(
        withForge({
          projects: [
            {
              project: "team/app",
              credential: "bot",
              registerWebhook: false,
              budgets: { monthlyCostUsd: 0 },
            },
          ],
        }),
      ),
    ).toEqual(["forges.0.projects.0.budgets.monthlyCostUsd"]);
  });

  it("keeps approval off unless the host allows it", () => {
    expect(hostConfigSchema.parse(runner).approvalAllowed).toBe(false);
  });
});

describe("host config metrics endpoint", () => {
  it("has no metrics port and per-Project labels by default", () => {
    const config = hostConfigSchema.parse({ command: "api", databaseUrl });
    expect(config.metricsPort).toBeUndefined();
    expect(config.metricsProjectLabels).toBe(true);
  });

  it.each(["api", "all"])(
    "%s rejects a metrics port equal to its listen port, explicit or default",
    (command) => {
      expect(
        issuesFor({ command, databaseUrl, port: 9100, metricsPort: 9100 }),
      ).toEqual(["metricsPort"]);
      expect(issuesFor({ command, databaseUrl, metricsPort: 8080 })).toEqual([
        "metricsPort",
      ]);
      expect(issuesFor({ command, databaseUrl, metricsPort: 9100 })).toEqual(
        [],
      );
    },
  );

  it("lets roles that serve no metrics keep any metrics port", () => {
    expect(
      issuesFor({ command: "worker", databaseUrl, metricsPort: 8081 }),
    ).toEqual([]);
  });
});

describe("host config web sign-in", () => {
  const authSecret = "a".repeat(32);
  const publicUrl = "https://crunch-it.example.com";
  const forge = (oauth?: object) => ({
    baseUrl: "https://gitlab.example.com",
    credentials: { bot: { tokenEnv: "GITLAB_TOKEN" } },
    ...(oauth ? { oauth } : {}),
  });
  const oauth = { clientId: "id", clientSecretEnv: "GITLAB_OAUTH_SECRET" };

  it("has no web sign-in without an oauth client", () => {
    const config = hostConfigSchema.parse({
      command: "api",
      databaseUrl,
      forges: [forge()],
    });
    expect(config.forges[0]?.oauth).toBeUndefined();
    expect(config.authSecret).toBeUndefined();
  });

  it("gives an oauth client no admins by default", () => {
    const config = hostConfigSchema.parse({
      command: "api",
      databaseUrl,
      authSecret,
      publicUrl,
      forges: [forge(oauth)],
    });
    expect(config.forges[0]?.oauth).toEqual({ ...oauth, admins: [] });
  });

  it.each(["api", "all"])(
    "%s requires authSecret and publicUrl with an oauth client",
    (command) => {
      expect(
        issuesFor({
          command,
          databaseUrl,
          webhookSecret: authSecret,
          forges: [forge(oauth)],
        }),
      ).toEqual(["authSecret", "publicUrl"]);
    },
  );

  it("rejects two sign-in Forges with the same provider id", () => {
    expect(
      issuesFor({
        command: "api",
        databaseUrl,
        authSecret,
        publicUrl,
        forges: [
          { ...forge(oauth), baseUrl: "https://gitlab-a.example.com" },
          { ...forge(oauth), baseUrl: "https://gitlab.a.example.com" },
        ],
      }),
    ).toEqual(["forges.1.baseUrl"]);
  });

  it("lets roles that serve no web app skip authSecret", () => {
    expect(
      issuesFor({ command: "builder", databaseUrl, forges: [forge(oauth)] }),
    ).toEqual([]);
  });

  it("rejects a short authSecret and an invalid clientSecretEnv", () => {
    expect(
      issuesFor({
        command: "api",
        databaseUrl,
        publicUrl,
        authSecret: "short",
        forges: [forge({ ...oauth, clientSecretEnv: "1BAD" })],
      }),
    ).toEqual(["authSecret", "forges.0.oauth.clientSecretEnv"]);
  });

  it("takes webDir as an absolute path", () => {
    expect(issuesFor({ command: "api", databaseUrl, webDir: "dist" })).toEqual([
      "webDir",
    ]);
    expect(
      issuesFor({ command: "api", databaseUrl, webDir: "/srv/web" }),
    ).toEqual([]);
  });
});
