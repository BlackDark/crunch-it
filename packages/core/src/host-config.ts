import { z } from "zod";

export const roles = ["api", "worker", "runner", "builder", "all"] as const;
export const commands = [...roles, "migrate"] as const;
export type Role = (typeof roles)[number];
export type Command = (typeof commands)[number];

export const hostConfigSchema = z
  .strictObject({
    command: z.enum(commands),
    mode: z.enum(["production", "development"]).default("production"),
    databaseUrl: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
    port: z.coerce.number().int().min(0).max(65535).optional(),
  })
  .superRefine((config, ctx) => {
    if (config.command !== "runner") {
      if (config.databaseUrl === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["databaseUrl"],
          message: `required for ${config.command}`,
        });
      }
      return;
    }
    if (config.databaseUrl !== undefined && config.mode === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["databaseUrl"],
        message: "must not be set for runner in production mode",
      });
    }
  });

export type HostConfig = z.infer<typeof hostConfigSchema>;
