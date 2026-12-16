import {
  deriveSigningToken,
  type ForgeConfig,
  type HostConfig,
  type MasterKey,
  type Result,
  trimSlashes,
} from "@crunch-it/core";
import { and, eq, sql as expression, inArray, notInArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Sql } from "../db/client.ts";
import {
  forgeCredential,
  forgeGroup,
  forgeInstance,
  project,
} from "../db/schema.ts";
import {
  type GitlabClient,
  type GitlabProject,
  gitlabClient,
} from "../forge/gitlab.ts";

type Db = ReturnType<typeof drizzle>;
type Env = Record<string, string | undefined>;
type ProjectRow = typeof project.$inferSelect;

const onboardingLockId = 7_319_840_311_046_002n;

/** GitLab's 403 answer by Project row id, for Projects whose webhook it refused to create. */
export type RefusedHooks = Map<number, string>;
export type OnboardingDeps = {
  sql: Sql;
  config: HostConfig;
  env: Env;
  /** Shared by all runs of one process, so a restart tries them again. */
  refusedHooks: RefusedHooks;
};
export type OnboardingReport = {
  onboarded: string[];
  disabled: string[];
  errors: string[];
  /** Projects with `registerWebhook: false` or a refused webhook, and `groupWebhook` groups: their hook is set up by hand at this URL. */
  manualHooks: { path: string; url: string; refusal?: string }[];
};

type WantedGroup = { externalId: number; path: string };

type Wanted = {
  gitlab: GitlabProject;
  credential: string;
  registerWebhook: boolean;
  /** The `groupWebhook` group whose hook carries this Project's events. */
  group?: WantedGroup;
};

export function currentMasterKey(config: HostConfig): MasterKey | undefined {
  return config.webhookSecret === undefined
    ? undefined
    : { secret: config.webhookSecret, version: config.webhookSecretVersion };
}

export function webhookUrl(config: HostConfig, projectId: number) {
  const base = config.publicUrl ?? "";
  return `${trimSlashes(base)}/webhooks/${projectId}`;
}

const groupHookPath = (groupId: number) => `/webhooks/groups/${groupId}`;

/** The webhook URL for messages to an admin: says so when publicUrl is unset instead of printing a bare path. */
export function shownWebhookUrl(
  config: HostConfig,
  target: { projectId: number } | { groupId: number },
) {
  const path =
    "projectId" in target
      ? `/webhooks/${target.projectId}`
      : groupHookPath(target.groupId);
  return config.publicUrl
    ? `${trimSlashes(config.publicUrl)}${path}`
    : `<publicUrl>${path} (publicUrl is not set)`;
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

type AllowList = { projects: Wanted[]; groups: WantedGroup[] };

/** GitLab fires a group hook only for Projects in the group's namespace tree, not for Projects shared into it. */
const insideGroup = (project: GitlabProject, group: WantedGroup) =>
  project.path_with_namespace
    .toLowerCase()
    .startsWith(`${group.path.toLowerCase()}/`);

async function resolveAllowList(
  forge: ForgeConfig,
  clients: Map<string, GitlabClient>,
): Promise<Result<AllowList>> {
  const wanted = new Map<number, Wanted>();
  const groups = new Map<number, WantedGroup>();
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
    const reader = client(entry.discoveryCredential ?? entry.credential);
    const listed = await reader.groupProjects(
      entry.group,
      entry.includeSubgroups,
    );
    if (!listed.ok) return listed;
    let group: WantedGroup | undefined;
    if (entry.groupWebhook) {
      const found = await reader.group(entry.group);
      if (!found.ok) return found;
      group = { externalId: found.value.id, path: found.value.full_path };
      groups.set(group.externalId, group);
    }
    for (const gitlab of listed.value) {
      if (gitlab.archived || wanted.has(gitlab.id)) continue;
      const covering = group && insideGroup(gitlab, group) ? group : undefined;
      wanted.set(gitlab.id, {
        gitlab,
        credential: entry.credential,
        registerWebhook: entry.registerWebhook && covering === undefined,
        group: covering,
      });
    }
  }
  return {
    ok: true,
    value: { projects: [...wanted.values()], groups: [...groups.values()] },
  };
}

/** Stores the `groupWebhook` groups and disables those no longer listed; returns their row ids by GitLab id. */
async function syncGroups(
  db: Db,
  config: HostConfig,
  forgeInstanceId: number,
  groups: WantedGroup[],
  report: OnboardingReport,
) {
  const ids = new Map<number, number>();
  for (const group of groups) {
    const values = {
      forgeInstanceId,
      externalId: group.externalId,
      path: group.path,
      enabled: true,
    };
    const [row] = await db
      .insert(forgeGroup)
      .values(values)
      .onConflictDoUpdate({
        target: [forgeGroup.forgeInstanceId, forgeGroup.externalId],
        set: values,
      })
      .returning();
    if (row === undefined) continue;
    ids.set(group.externalId, row.id);
    report.manualHooks.push({
      path: row.path,
      url: shownWebhookUrl(config, { groupId: row.id }),
    });
  }
  const kept = groups.map((group) => group.externalId);
  await db
    .update(forgeGroup)
    .set({ enabled: false })
    .where(
      and(
        eq(forgeGroup.forgeInstanceId, forgeInstanceId),
        kept.length > 0 ? notInArray(forgeGroup.externalId, kept) : undefined,
      ),
    );
  return ids;
}

async function ensureWebhook(
  db: Db,
  config: HostConfig,
  row: ProjectRow,
  client: GitlabClient,
  refusedHooks: RefusedHooks,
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
  if (!created.ok && created.status === 403)
    refusedHooks.set(row.id, created.error);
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
  const unhooked = await deleteWebhook(db, row, baseUrl, env);
  await db
    .update(project)
    .set({
      enabled: false,
      ...(unhooked.ok && row.registerWebhook ? { webhookId: null } : {}),
    })
    .where(eq(project.id, row.id));
  return unhooked;
}

async function deleteWebhook(
  db: Db,
  row: ProjectRow,
  baseUrl: string,
  env: Env,
): Promise<Result<void>> {
  if (!row.registerWebhook || row.webhookId === null)
    return { ok: true, value: undefined };
  const [credential] = await db
    .select()
    .from(forgeCredential)
    .where(eq(forgeCredential.id, row.credentialId));
  const client = clientFor(baseUrl, credential?.secretRef ?? "", env);
  if (!client.ok) return client;
  const deleted = await client.value.deleteHook(row.externalId, row.webhookId);
  if (!deleted.ok && deleted.status !== 404) return deleted;
  return { ok: true, value: undefined };
}

async function disableAll(
  db: Db,
  rows: { project: ProjectRow; baseUrl: string }[],
  env: Env,
  report: OnboardingReport,
) {
  for (const { project: row, baseUrl } of rows) {
    const disabled = await disableProject(db, row, baseUrl, env);
    report.disabled.push(row.path);
    if (!disabled.ok)
      report.errors.push(`${row.path}: webhook not deleted: ${disabled.error}`);
  }
}

async function syncForge(
  db: Db,
  config: HostConfig,
  forge: ForgeConfig,
  env: Env,
  refusedHooks: RefusedHooks,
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
  const groupIds = await syncGroups(
    db,
    config,
    instance.value.id,
    wanted.value.groups,
    report,
  );

  for (const entry of wanted.value.projects) {
    const groupId = entry.group && groupIds.get(entry.group.externalId);
    const values = {
      forgeInstanceId: instance.value.id,
      credentialId: credentialIds.get(entry.credential) as number,
      externalId: entry.gitlab.id,
      path: entry.gitlab.path_with_namespace,
      defaultBranch: entry.gitlab.default_branch,
      registerWebhook: entry.registerWebhook,
      groupId: groupId ?? null,
      enabled: true,
      ...(entry.registerWebhook ? {} : { webhookId: null }),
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
    if (row.registerWebhook && !refusedHooks.has(row.id)) {
      const hooked = await ensureWebhook(
        db,
        config,
        row,
        clients.get(entry.credential) as GitlabClient,
        refusedHooks,
      );
      if (!hooked.ok && !refusedHooks.has(row.id)) {
        report.errors.push(`${row.path}: ${hooked.error}`);
        continue;
      }
    }
    const refusal = refusedHooks.get(row.id);
    const hookedByHand = !row.registerWebhook || refusal !== undefined;
    if (hookedByHand && row.groupId === null)
      report.manualHooks.push({
        path: row.path,
        url: shownWebhookUrl(config, { projectId: row.id }),
        refusal,
      });
    report.onboarded.push(row.path);
  }

  const keptIds = wanted.value.projects.map((entry) => entry.gitlab.id);
  const removed = await db
    .select({ project, baseUrl: forgeInstance.baseUrl })
    .from(project)
    .innerJoin(forgeInstance, eq(project.forgeInstanceId, forgeInstance.id))
    .where(
      and(
        eq(project.forgeInstanceId, instance.value.id),
        eq(project.enabled, true),
        keptIds.length > 0
          ? notInArray(project.externalId, keptIds)
          : undefined,
      ),
    );
  await disableAll(db, removed, env, report);
  return { ok: true, value: undefined };
}

async function disableRemovedForges(
  db: Db,
  config: HostConfig,
  env: Env,
  report: OnboardingReport,
) {
  const configured = config.forges
    .filter((forge) => Object.keys(forge.credentials).length > 0)
    .map((forge) => trimSlashes(forge.baseUrl));
  const orphaned = await db
    .select({ project, baseUrl: forgeInstance.baseUrl })
    .from(project)
    .innerJoin(forgeInstance, eq(project.forgeInstanceId, forgeInstance.id))
    .where(
      and(
        eq(project.enabled, true),
        configured.length > 0
          ? notInArray(
              expression<string>`rtrim(${forgeInstance.baseUrl}, '/')`,
              configured,
            )
          : undefined,
      ),
    );
  await disableAll(db, orphaned, env, report);
  await db
    .update(forgeGroup)
    .set({ enabled: false })
    .where(
      configured.length > 0
        ? notInArray(
            forgeGroup.forgeInstanceId,
            db
              .select({ id: forgeInstance.id })
              .from(forgeInstance)
              .where(
                inArray(
                  expression<string>`rtrim(${forgeInstance.baseUrl}, '/')`,
                  configured,
                ),
              ),
          )
        : undefined,
    );
}

export async function syncAllowList({
  sql,
  config,
  env,
  refusedHooks,
}: OnboardingDeps): Promise<OnboardingReport> {
  const db = drizzle(sql);
  const report: OnboardingReport = {
    onboarded: [],
    disabled: [],
    errors: [],
    manualHooks: [],
  };
  const lock = await sql.reserve();
  try {
    const [held] = await lock<{ locked: boolean }[]>`
      select pg_try_advisory_lock(${onboardingLockId}) as locked`;
    if (!held?.locked) return report;
    try {
      for (const forge of config.forges) {
        const synced = await syncForge(
          db,
          config,
          forge,
          env,
          refusedHooks,
          report,
        );
        if (!synced.ok) report.errors.push(`${forge.baseUrl}: ${synced.error}`);
      }
      await disableRemovedForges(db, config, env, report);
    } finally {
      await lock`select pg_advisory_unlock(${onboardingLockId})`;
    }
  } finally {
    lock.release();
  }
  return report;
}
