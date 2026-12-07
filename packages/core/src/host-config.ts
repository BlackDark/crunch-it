import { z } from "zod";

export const roles = ["api", "worker", "runner", "builder", "all"] as const;
export const commands = [...roles, "migrate", "webhook"] as const;
export type Role = (typeof roles)[number];
export type Command = (typeof commands)[number];

const credentialName = z.string().min(1);
const masterSecret = z.string().min(32);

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
      tokenEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    }),
  ),
  groups: z
    .array(
      z.strictObject({
        ...allowListEntry,
        group: z.string().min(1),
        includeSubgroups: z.boolean().default(false),
        discoveryCredential: credentialName.optional(),
      }),
    )
    .default([]),
  projects: z
    .array(z.strictObject({ ...allowListEntry, project: z.string().min(1) }))
    .default([]),
});

export type ForgeConfig = z.infer<typeof forgeSchema>;

const needsDatabase = (command: Command) => command !== "runner";
const onboards = (command: Command) =>
  command === "worker" || command === "all" || command === "webhook";

export const hostConfigSchema = z
  .strictObject({
    command: z.enum(commands),
    mode: z.enum(["production", "development"]).default("production"),
    databaseUrl: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
    port: z.coerce.number().int().min(0).max(65535).optional(),
    publicUrl: z.url({ protocol: /^https?$/ }).optional(),
    webhookSecret: masterSecret.optional(),
    webhookSecretVersion: z.coerce.number().int().min(1).default(1),
    webhookPreviousSecret: masterSecret.optional(),
    forges: z.array(forgeSchema).default([]),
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
    const registers = config.forges.some((forge) =>
      [...forge.groups, ...forge.projects].some(
        (entry) => entry.registerWebhook,
      ),
    );
    if (
      registers &&
      onboards(config.command) &&
      config.publicUrl === undefined
    ) {
      issue(["publicUrl"], "required to register webhooks");
    }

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
