import {
  deriveSigningToken,
  type ForgeConfig,
  type HostConfig,
  type MasterKey,
  type Result,
} from "@crunch-it/core";
import { and, eq, notInArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Sql } from "../db/client.ts";
import { forgeCredential, forgeInstance, project } from "../db/schema.ts";
import {
  type GitlabClient,
  type GitlabProject,
  gitlabClient,
} from "../forge/gitlab.ts";

type Db = ReturnType<typeof drizzle>;
type Env = Record<string, string | undefined>;
type ProjectRow = typeof project.$inferSelect;

const onboardingLockId = 7_319_840_311_046_002n;

export type OnboardingDeps = { sql: Sql; config: HostConfig; env: Env };
export type OnboardingReport = {
  onboarded: string[];
  disabled: string[];
  errors: string[];
};

type Wanted = {
  gitlab: GitlabProject;
  credential: string;
  registerWebhook: boolean;
};

export function currentMasterKey(config: HostConfig): MasterKey | undefined {
  return config.webhookSecret === undefined
    ? undefined
    : { secret: config.webhookSecret, version: config.webhookSecretVersion };
}

export function webhookUrl(config: HostConfig, projectId: number) {
  const base = config.publicUrl ?? "";
  return `${base.replace(/\/$/, "")}/webhooks/${projectId}`;
}

export function clientFor(
  baseUrl: string,
  secretRef: string,
  env: Env,
): Result<GitlabClient> {
  const token = env[secretRef];
  return token
    ? { ok: true, value: gitlabClient(baseUrl, token) }
    : { ok: false, error: `environment variable ${secretRef} is not set` };
}

async function upsertInstance(
  db: Db,
  forge: ForgeConfig,
  client: GitlabClient,
) {
  const metadata = await client.metadata();
  if (!metadata.ok) return metadata;
  const version =
    typeof metadata.value.version === "string" ? metadata.value.version : null;
  const values = {
    kind: forge.kind,
    baseUrl: forge.baseUrl,
    version,
    metadata: metadata.value,
    detectedAt: new Date(),
  };
  const [row] = await db
    .insert(forgeInstance)
    .values(values)
    .onConflictDoUpdate({ target: forgeInstance.baseUrl, set: values })
    .returning();
  return { ok: true as const, value: row as typeof forgeInstance.$inferSelect };
}

async function upsertCredential(
  db: Db,
  forgeInstanceId: number,
  name: string,
  secretRef: string,
  client: GitlabClient,
) {
  const user = await client.currentUser();
  if (!user.ok) return user;
  const values = {
    forgeInstanceId,
    name,
    secretRef,
    botUserId: user.value.id,
    botUsername: user.value.username,
  };
  const [row] = await db
    .insert(forgeCredential)
    .values(values)
    .onConflictDoUpdate({
      target: [forgeCredential.forgeInstanceId, forgeCredential.name],
      set: values,
    })
    .returning();
  return {
    ok: true as const,
    value: row as typeof forgeCredential.$inferSelect,
  };
}

async function resolveAllowList(
  forge: ForgeConfig,
  clients: Map<string, GitlabClient>,
): Promise<Result<Wanted[]>> {
  const wanted = new Map<number, Wanted>();
  const client = (name: string) => clients.get(name) as GitlabClient;

  for (const entry of forge.projects) {
    const found = await client(entry.credential).project(entry.project);
    if (!found.ok) return found;
    if (found.value.archived || wanted.has(found.value.id)) continue;
    wanted.set(found.value.id, {
      gitlab: found.value,
      credential: entry.credential,
      registerWebhook: entry.registerWebhook,
    });
  }
  for (const entry of forge.groups) {
    const listed = await client(
      entry.discoveryCredential ?? entry.credential,
    ).groupProjects(entry.group, entry.includeSubgroups);
    if (!listed.ok) return listed;
    for (const gitlab of listed.value) {
      if (gitlab.archived || wanted.has(gitlab.id)) continue;
      wanted.set(gitlab.id, {
        gitlab,
        credential: entry.credential,
        registerWebhook: entry.registerWebhook,
      });
    }
  }
  return { ok: true, value: [...wanted.values()] };
}

async function ensureWebhook(
  db: Db,
  config: HostConfig,
  row: ProjectRow,
  client: GitlabClient,
): Promise<Result<void>> {
  const key = currentMasterKey(config);
  if (key === undefined)
    return { ok: false, error: "webhookSecret is not set" };
  if (row.webhookId !== null) {
    const existing = await client.hook(row.externalId, row.webhookId);
    if (existing.ok) return { ok: true, value: undefined };
    if (existing.status !== 404) return existing;
  }
  const token = deriveSigningToken(key, {
    forgeInstanceId: row.forgeInstanceId,
    projectId: row.id,
  });
  const created = await client.createHook(
    row.externalId,
    webhookUrl(config, row.id),
    token,
  );
  if (!created.ok) return created;
  await db
    .update(project)
    .set({ webhookId: created.value.id, signingKeyVersion: key.version })
    .where(eq(project.id, row.id));
  return { ok: true, value: undefined };
}

export async function disableProject(
  db: Db,
  row: ProjectRow,
  baseUrl: string,
  env: Env,
): Promise<Result<void>> {
  if (row.registerWebhook && row.webhookId !== null) {
    const [credential] = await db
      .select()
      .from(forgeCredential)
      .where(eq(forgeCredential.id, row.credentialId));
    const client = clientFor(baseUrl, credential?.secretRef ?? "", env);
    if (!client.ok) return client;
    const deleted = await client.value.deleteHook(
      row.externalId,
      row.webhookId,
    );
    if (!deleted.ok && deleted.status !== 404) return deleted;
  }
  await db
    .update(project)
    .set({
      enabled: false,
      ...(row.registerWebhook ? { webhookId: null } : {}),
    })
    .where(eq(project.id, row.id));
  return { ok: true, value: undefined };
}

async function syncForge(
  db: Db,
  config: HostConfig,
  forge: ForgeConfig,
  env: Env,
  report: OnboardingReport,
): Promise<Result<void>> {
  const clients = new Map<string, GitlabClient>();
  for (const [name, credential] of Object.entries(forge.credentials)) {
    const client = clientFor(forge.baseUrl, credential.tokenEnv, env);
    if (!client.ok) return client;
    clients.set(name, client.value);
  }
  const anyClient = clients.values().next().value;
  if (anyClient === undefined) return { ok: true, value: undefined };

  const instance = await upsertInstance(db, forge, anyClient);
  if (!instance.ok) return instance;
  const credentialIds = new Map<string, number>();
  for (const [name, credential] of Object.entries(forge.credentials)) {
    const row = await upsertCredential(
      db,
      instance.value.id,
      name,
      credential.tokenEnv,
      clients.get(name) as GitlabClient,
    );
    if (!row.ok) return row;
    credentialIds.set(name, row.value.id);
  }

  const wanted = await resolveAllowList(forge, clients);
  if (!wanted.ok) return wanted;

  for (const entry of wanted.value) {
    const values = {
      forgeInstanceId: instance.value.id,
      credentialId: credentialIds.get(entry.credential) as number,
      externalId: entry.gitlab.id,
      path: entry.gitlab.path_with_namespace,
      defaultBranch: entry.gitlab.default_branch,
      registerWebhook: entry.registerWebhook,
      enabled: true,
    };
    const [row] = await db
      .insert(project)
      .values(values)
      .onConflictDoUpdate({
        target: [project.forgeInstanceId, project.externalId],
        set: values,
      })
      .returning();
    if (row === undefined) continue;
    if (row.registerWebhook) {
      const hooked = await ensureWebhook(
        db,
        config,
        row,
        clients.get(entry.credential) as GitlabClient,
      );
      if (!hooked.ok) {
        report.errors.push(`${row.path}: ${hooked.error}`);
        continue;
      }
    }
    report.onboarded.push(row.path);
  }

  const keptIds = wanted.value.map((entry) => entry.gitlab.id);
  const removed = await db
    .select()
    .from(project)
    .where(
      and(
        eq(project.forgeInstanceId, instance.value.id),
        eq(project.enabled, true),
        keptIds.length > 0
          ? notInArray(project.externalId, keptIds)
          : undefined,
      ),
    );
  for (const row of removed) {
    const disabled = await disableProject(db, row, forge.baseUrl, env);
    if (!disabled.ok) report.errors.push(`${row.path}: ${disabled.error}`);
    else report.disabled.push(row.path);
  }
  return { ok: true, value: undefined };
}

export async function syncAllowList({
  sql,
  config,
  env,
}: OnboardingDeps): Promise<Result<OnboardingReport>> {
  const db = drizzle(sql);
  const report: OnboardingReport = { onboarded: [], disabled: [], errors: [] };
  const lock = await sql.reserve();
  try {
    const [held] = await lock<{ locked: boolean }[]>`
      select pg_try_advisory_lock(${onboardingLockId}) as locked`;
    if (!held?.locked) return { ok: true, value: report };
    try {
      for (const forge of config.forges) {
        const synced = await syncForge(db, config, forge, env, report);
        if (!synced.ok) report.errors.push(`${forge.baseUrl}: ${synced.error}`);
      }
    } finally {
      await lock`select pg_advisory_unlock(${onboardingLockId})`;
    }
  } finally {
    lock.release();
  }
  return report.errors.length === 0
    ? { ok: true, value: report }
    : { ok: false, error: report.errors.join("\n") };
}
