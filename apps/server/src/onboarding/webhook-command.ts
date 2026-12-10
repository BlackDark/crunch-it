import {
  deriveSigningToken,
  type HostConfig,
  type Result,
} from "@crunch-it/core";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Sql } from "../db/client.ts";
import { forgeCredential, forgeInstance, project } from "../db/schema.ts";
import { clientFor, currentMasterKey, webhookUrl } from "./onboarding.ts";

type Env = Record<string, string | undefined>;
export type WebhookCommandDeps = { sql: Sql; config: HostConfig; env: Env };

const usage =
  "usage: crunch-it webhook token <project> | crunch-it webhook sync";

export async function webhookToken(
  { sql, config }: WebhookCommandDeps,
  path: string,
): Promise<Result<string>> {
  const key = currentMasterKey(config);
  if (key === undefined)
    return { ok: false, error: "webhookSecret is not set" };
  const rows = await drizzle(sql)
    .select()
    .from(project)
    .where(eq(project.path, path));
  const [row] = rows;
  if (row === undefined) return { ok: false, error: `unknown project ${path}` };
  if (rows.length > 1) {
    return { ok: false, error: `project ${path} exists on several forges` };
  }
  const token = deriveSigningToken(key, {
    forgeInstanceId: row.forgeInstanceId,
    projectId: row.id,
  });
  const url = config.publicUrl
    ? webhookUrl(config, row.id)
    : `<publicUrl>/webhooks/${row.id} (publicUrl is not set)`;
  return {
    ok: true,
    value: [
      `URL: ${url}`,
      `Signing token: ${token}`,
      "In GitLab (Settings > Webhooks): put the token into Signing token, not Secret token, and leave Secret token empty.",
      "Triggers: Merge request events and Comments. Keep SSL verification on.",
    ].join("\n"),
  };
}

export async function webhookSync({
  sql,
  config,
  env,
}: WebhookCommandDeps): Promise<Result<string[]>> {
  const key = currentMasterKey(config);
  if (key === undefined)
    return { ok: false, error: "webhookSecret is not set" };
  const db = drizzle(sql);
  const rows = await db
    .select({
      project,
      baseUrl: forgeInstance.baseUrl,
      secretRef: forgeCredential.secretRef,
    })
    .from(project)
    .innerJoin(forgeInstance, eq(project.forgeInstanceId, forgeInstance.id))
    .innerJoin(forgeCredential, eq(project.credentialId, forgeCredential.id))
    .where(eq(project.enabled, true));

  const lines: string[] = [];
  const errors: string[] = [];
  for (const { project: row, baseUrl, secretRef } of rows) {
    if (row.registerWebhook && row.webhookId === null) continue;
    if (row.registerWebhook && row.webhookId !== null) {
      const client = clientFor(baseUrl, secretRef, env);
      if (!client.ok) {
        errors.push(`${row.path}: ${client.error}`);
        continue;
      }
      const token = deriveSigningToken(key, {
        forgeInstanceId: row.forgeInstanceId,
        projectId: row.id,
      });
      const updated = await client.value.updateHook(
        row.externalId,
        row.webhookId,
        webhookUrl(config, row.id),
        token,
      );
      if (!updated.ok) {
        errors.push(`${row.path}: ${updated.error}`);
        continue;
      }
    }
    await db
      .update(project)
      .set({ signingKeyVersion: key.version })
      .where(eq(project.id, row.id));
    lines.push(`${row.path}: key version ${key.version}`);
  }
  return errors.length === 0
    ? { ok: true, value: lines }
    : { ok: false, error: [...lines, ...errors].join("\n") };
}

export async function runWebhookCommand(
  deps: WebhookCommandDeps,
  args: string[],
): Promise<Result<string>> {
  const [subcommand, ...rest] = args;
  if (subcommand === "token" && rest.length === 1 && rest[0]) {
    return webhookToken(deps, rest[0]);
  }
  if (subcommand === "sync" && rest.length === 0) {
    const synced = await webhookSync(deps);
    return synced.ok ? { ok: true, value: synced.value.join("\n") } : synced;
  }
  return { ok: false, error: usage };
}
