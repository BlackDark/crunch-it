import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import { configLayerShape } from "./config-layer.ts";
import { profileSpecSchema } from "./profile-spec.ts";
import { engineModelSchema, priceSchema } from "./run-protocol.ts";
import { trimSlashes } from "./url.ts";

/**
 * The stable id of a Forge's sign-in provider, from its base URL: it is part
 * of the callback URL registered in the Forge's OAuth application.
 */
export const providerIdOf = (baseUrl: string) =>
  trimSlashes(baseUrl)
    .replace(/^https?:\/\//, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");

export const roles = ["api", "worker", "runner", "builder", "all"] as const;
export const commands = [
  ...roles,
  "migrate",
  "webhook",
  "profile",
  "usage",
  "learnings",
] as const;
export type Role = (typeof roles)[number];

/** The listen port of each role when `port` is unset. */
export const defaultPorts: Record<Role, number> = {
  api: 8080,
  worker: 8081,
  runner: 8082,
  builder: 8083,
  all: 8080,
};
export type Command = (typeof commands)[number];

/** The seed of the Pi Profile spec: pi-web-access with GitHub cloning off. */
const defaultProfile = {
  packages: ["npm:pi-web-access@0.48.0"],
  integrity: {
    "pi-web-access@0.48.0":
      "sha512-9+B5e2kLtN0qYs2LZ6D8yOI9TbjQTnf4AKON/Qy2nseE//fH71u60Icul6Ua7Pp7R5Ro1oPJpiDqdUut730UOg==",
  },
  agentFiles: {
    "web-search.json": `${JSON.stringify({ githubClone: { enabled: false } })}\n`,
  },
};

const credentialName = z.string().min(1);
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const absolutePath = z.string().refine(isAbsolute, "must be an absolute path");
const positive = z.coerce.number().positive();

/** Whether `child` is `parent` itself or inside it. */
export const isPathInside = (parent: string, child: string) => {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
};
const masterSecret = z.string().min(32);

const cap = z.number().positive();
const countCap = z.number().int().positive();

/** Spend caps over a UTC day and a UTC calendar month. */
const spendCaps = {
  dailyCostUsd: cap.optional(),
  dailyTokens: countCap.optional(),
  monthlyCostUsd: cap.optional(),
  monthlyTokens: countCap.optional(),
};
export type SpendCaps = z.infer<z.ZodObject<typeof spendCaps>>;

/** Caps of one reply Run; the nearest entry that sets a key wins. */
const replyCaps = {
  replyMaxTokens: countCap.optional(),
  replyMaxTurns: countCap.optional(),
};
const entryCaps = { ...spendCaps, ...replyCaps };
const projectBudgetsSchema = z.strictObject(entryCaps);
export type EntryBudgets = z.infer<typeof projectBudgetsSchema>;

const groupBudgetsSchema = z.strictObject({
  ...entryCaps,
  subgroups: z
    .array(z.strictObject({ group: z.string().min(1), ...entryCaps }))
    .optional(),
});

const allowListEntry = {
  credential: credentialName,
  registerWebhook: z.boolean().default(true),
};

const forgeSchema = z.strictObject({
  kind: z.literal("gitlab").default("gitlab"),
  baseUrl: z.url({ protocol: /^https?$/ }),
  credentials: z.record(
    credentialName,
    z.strictObject({
      tokenEnv: envName,
    }),
  ),
  /** The Forge's OAuth application for web sign-in. */
  oauth: z
    .strictObject({
      clientId: z.string().min(1),
      clientSecretEnv: envName,
      /** Usernames that see every Project of this Forge in the web app. */
      admins: z.array(z.string().min(1)).default([]),
    })
    .optional(),
  groups: z
    .array(
      z
        .strictObject({
          ...allowListEntry,
          group: z.string().min(1),
          includeSubgroups: z.boolean().default(false),
          /** Projects of other namespaces that are shared into the group. */
          includeShared: z.boolean().default(true),
          discoveryCredential: credentialName.optional(),
          /** Events come through one group webhook an Owner registered by hand; no Project hooks. */
          groupWebhook: z.boolean().optional(),
          budgets: groupBudgetsSchema.optional(),
        })
        .superRefine((entry, ctx) => {
          entry.budgets?.subgroups?.forEach((subgroup, i) => {
            // GitLab paths ignore case, and so does matching them at Run time.
            const inside = subgroup.group
              .toLowerCase()
              .startsWith(`${entry.group.toLowerCase()}/`);
            if (!inside)
              ctx.addIssue({
                code: "custom",
                path: ["budgets", "subgroups", i, "group"],
                message: `must be a subgroup of ${entry.group}`,
              });
          });
        }),
    )
    .default([]),
  projects: z
    .array(
      z.strictObject({
        ...allowListEntry,
        project: z.string().min(1),
        budgets: projectBudgetsSchema.optional(),
      }),
    )
    .default([]),
});

export type ForgeConfig = z.infer<typeof forgeSchema>;

export const accessLevels = {
  guest: 10,
  reporter: 20,
  developer: 30,
  maintainer: 40,
  owner: 50,
} as const;
const memberRoles = Object.keys(accessLevels) as (keyof typeof accessLevels)[];

/** Layer keys a host may let `review` and `full review` override. */
export const overridableKeys = [
  "language",
  "instructions",
  "review.minSeverity",
  "review.maxFindings",
  "review.suggestionMaxLines",
  "review.verify",
  "context.ref",
  "web.enabled",
] as const;

const learningCapsSchema = z.strictObject({
  /** Active Learnings that reach one Project, its groups' included. */
  maxActive: countCap.default(50),
  /** Their text in bytes. */
  maxActiveBytes: countCap.default(8192),
  /** Pending Learnings of one Project. */
  maxPending: countCap.default(20),
});

export type LearningCaps = z.infer<typeof learningCapsSchema>;
export const defaultLearningCaps: LearningCaps = learningCapsSchema.parse({});

const budgetsSchema = z.strictObject({
  maxFiles: countCap.default(300),
  maxLines: countCap.default(20_000),
  maxBytes: countCap.default(2_000_000),
  maxTokens: countCap.default(1_000_000),
  maxCostUsd: cap.default(5),
  /** Per reply Run, over all its discussions; `maxTokens` still bounds it. */
  replyMaxTokens: countCap.default(500_000),
  /** Per discussion a reply Run answers. */
  replyMaxTurns: countCap.default(8),
  rawDiffMaxBytes: countCap.default(50 * 1024 * 1024),
  dailyCostUsd: cap.default(50),
  dailyTokens: countCap.default(50_000_000),
  monthlyCostUsd: cap.optional(),
  monthlyTokens: countCap.optional(),
  hourlyRuns: countCap.default(20),
  hourlyCostUsd: cap.default(20),
});

export type Budgets = z.infer<typeof budgetsSchema>;
export const defaultBudgets: Budgets = budgetsSchema.parse({});

const needsDatabase = (command: Command) => command !== "runner";
const onboards = (command: Command) =>
  command === "worker" || command === "all" || command === "webhook";

export const hostConfigSchema = z
  .strictObject({
    command: z.enum(commands),
    mode: z.enum(["production", "development"]).default("production"),
    databaseUrl: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
    port: z.coerce.number().int().min(0).max(65535).optional(),
    metricsPort: z.coerce.number().int().min(1).max(65535).optional(),
    metricsProjectLabels: z.boolean().default(true),
    publicUrl: z.url({ protocol: /^https?$/ }).optional(),
    webhookSecret: masterSecret.optional(),
    webhookSecretVersion: z.coerce.number().int().min(1).default(1),
    webhookPreviousSecret: masterSecret.optional(),
    authSecret: masterSecret.optional(),
    webDir: absolutePath.optional(),
    forges: z.array(forgeSchema).default([]),
    repoCacheDir: absolutePath.default(join(tmpdir(), "crunch-it", "repos")),
    repoCacheMaxAgeDays: positive.default(7),
    repoCacheMaxSizeGb: positive.default(20),
    repoCacheSweepMinutes: positive.default(60),
    runDir: absolutePath.default(join(tmpdir(), "crunch-it", "runs")),
    models: z
      .strictObject({
        review: engineModelSchema,
        summary: engineModelSchema,
        fallback: engineModelSchema.optional(),
      })
      .optional(),
    prices: z.record(z.string().min(1), priceSchema).default({}),
    scenarioFile: absolutePath.optional(),
    ...z.strictObject(configLayerShape).partial().shape,
    allowedContextRefs: z.array(z.enum(["head", "branch"])).default([]),
    prompts: z
      .strictObject({
        review: absolutePath,
        walkthrough: absolutePath,
        reply: absolutePath,
      })
      .partial()
      .default({}),
    runnerSocket: absolutePath.optional(),
    runnerWatchdogSeconds: positive.default(1800),
    profile: profileSpecSchema.default(defaultProfile),
    profileDir: absolutePath.default(join(tmpdir(), "crunch-it", "profiles")),
    profileKeep: z.coerce.number().int().min(1).default(10),
    profileMaxTarballMb: positive.default(200),
    profileMaxUnpackedMb: positive.default(1000),
    webAllowed: z.boolean().default(false),
    webTools: z.array(z.string().min(1)).default(["web_search"]),
    commandOverrides: z
      .array(z.enum(overridableKeys))
      .default(["review.minSeverity"]),
    replyMinRole: z.enum(memberRoles).default("developer"),
    approvalAllowed: z.boolean().default(false),
    learningsAllowed: z.boolean().default(false),
    /** Shows Change Request authors in the web app (issue #87). */
    showAuthors: z.boolean().default(false),
    learningCaps: learningCapsSchema.default(defaultLearningCaps),
    budgets: budgetsSchema.default(defaultBudgets),
  })
  .superRefine((config, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });

    if (needsDatabase(config.command) && config.databaseUrl === undefined) {
      issue(["databaseUrl"], `required for ${config.command}`);
    }
    if (
      config.command === "runner" &&
      config.databaseUrl !== undefined &&
      config.mode === "production"
    ) {
      issue(["databaseUrl"], "must not be set for runner in production mode");
    }

    if (
      (config.command === "api" || config.command === "all") &&
      config.metricsPort !== undefined
    ) {
      const port = config.port ?? defaultPorts[config.command];
      if (config.metricsPort === port)
        issue(
          ["metricsPort"],
          `must differ from the ${config.command} listen port ${port}, which serves webhooks`,
        );
    }

    if (config.command === "runner" && config.runnerSocket === undefined) {
      issue(["runnerSocket"], "required for runner");
    }

    const namedProviders = new Map<string, string>();
    for (const [role, model] of Object.entries(config.models ?? {})) {
      if (model === undefined || !("provider" in model)) continue;
      const access = `${model.apiKeyEnv} ${model.baseUrl ?? ""}`;
      const first = namedProviders.get(model.provider);
      if (first === undefined) namedProviders.set(model.provider, access);
      else if (first !== access)
        issue(
          ["models", role],
          `roles on provider ${model.provider} need the same apiKeyEnv and baseUrl`,
        );
    }

    if (config.scenarioFile !== undefined && config.mode !== "development") {
      issue(["scenarioFile"], "only in development mode");
    }

    if (
      isPathInside(config.repoCacheDir, config.runDir) ||
      isPathInside(config.runDir, config.repoCacheDir)
    ) {
      issue(["runDir"], "must not overlap repoCacheDir");
    }
    for (const other of [config.runDir, config.repoCacheDir]) {
      if (
        isPathInside(other, config.profileDir) ||
        isPathInside(config.profileDir, other)
      )
        issue(["profileDir"], "must not overlap runDir or repoCacheDir");
    }

    const managesWebhooks =
      config.command === "webhook" ||
      (onboards(config.command) && config.forges.length > 0);
    if (managesWebhooks && config.webhookSecret === undefined) {
      issue(["webhookSecret"], `required for ${config.command}`);
    }
    if (
      config.webhookPreviousSecret !== undefined &&
      config.webhookSecretVersion < 2
    ) {
      issue(
        ["webhookSecretVersion"],
        "must be at least 2 with webhookPreviousSecret",
      );
    }
    const registers = config.forges.some(
      (forge) =>
        forge.projects.some((entry) => entry.registerWebhook) ||
        forge.groups.some(
          (entry) => entry.registerWebhook && !entry.groupWebhook,
        ),
    );
    if (
      registers &&
      onboards(config.command) &&
      config.publicUrl === undefined
    ) {
      issue(["publicUrl"], "required to register webhooks");
    }

    const servesWeb = config.command === "api" || config.command === "all";
    if (servesWeb && config.forges.some((forge) => forge.oauth)) {
      if (config.authSecret === undefined)
        issue(["authSecret"], "required for web sign-in");
      if (config.publicUrl === undefined)
        issue(["publicUrl"], "required for web sign-in");
    }

    const forgeUrls = new Set<string>();
    const providerIds = new Set<string>();
    config.forges.forEach((forge, index) => {
      const url = trimSlashes(forge.baseUrl);
      if (forgeUrls.has(url))
        issue(["forges", index, "baseUrl"], `${url} is already a forges entry`);
      else if (forge.oauth && providerIds.has(providerIdOf(url)))
        issue(
          ["forges", index, "baseUrl"],
          `${url} has the same sign-in provider id as another forges entry`,
        );
      forgeUrls.add(url);
      if (forge.oauth) providerIds.add(providerIdOf(url));
    });

    config.forges.forEach((forge, index) => {
      const entries = [
        ...forge.groups.map((entry, i) => ({
          path: ["groups", i],
          names: [entry.credential, entry.discoveryCredential],
        })),
        ...forge.projects.map((entry, i) => ({
          path: ["projects", i],
          names: [entry.credential],
        })),
      ];
      for (const entry of entries) {
        for (const name of entry.names) {
          if (name !== undefined && !(name in forge.credentials)) {
            issue(
              ["forges", index, ...entry.path],
              `unknown credential ${name}`,
            );
          }
        }
      }
    });
  });

export type HostConfig = z.infer<typeof hostConfigSchema>;
