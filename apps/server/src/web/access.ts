import {
  accessLevels,
  type HostConfig,
  providerIdOf,
  trimSlashes,
} from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { forgeInstanceIdOf } from "../db/forge-instance.ts";
import { gitlabClient } from "../forge/gitlab.ts";
import type { ForgeAccess } from "../publishing/forge-context.ts";
import { signInForges } from "./auth.ts";

/** A role lookup the Forge does not answer within this counts as no answer. */
const forgeLookupMs = 5_000;

/** A signed-in user, on the Forge they signed in through. */
export type Viewer = {
  userId: string;
  username: string;
  name: string;
  image: string | null;
  forgeInstanceId: number;
  baseUrl: string;
  /** The user's id on the Forge. */
  forgeUserId: number;
  /** Listed in the Forge's `oauth.admins`: sees every Project. */
  admin: boolean;
};

export type VisibleProject = {
  id: number;
  externalId: number;
  path: string;
  accessLevel: number;
};

/** Seeing a Project needs Reporter; changing its Learnings, Maintainer. */
const viewLevel = accessLevels.reporter;
export const editLevel = accessLevels.maintainer;

/** How long the Projects read from the Forge stay valid. */
const accessTtlMs = 10 * 60 * 1000;
const lookups = 8;

async function forEachConcurrent<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await work(items[next++] as T);
    }),
  );
}

export type AccessDeps = {
  sql: Sql;
  host: Pick<HostConfig, "forges">;
  forge: ForgeAccess;
};

/** The viewer of a session's user, or undefined once its Forge is gone. */
export async function viewerOf(
  { sql, host }: Pick<AccessDeps, "sql" | "host">,
  userId: string,
): Promise<Viewer | undefined> {
  const [row] = await sql<
    {
      username: string;
      name: string;
      image: string | null;
      accountId: string;
      providerId: string;
    }[]
  >`
    select u.username, u.name, u.image, a.account_id as "accountId",
           a.provider_id as "providerId"
    from auth_user u join auth_account a on a.user_id = u.id
    where u.id = ${userId}`;
  if (!row) return undefined;
  const forge = signInForges(host).find(
    (f) => providerIdOf(f.baseUrl) === row.providerId,
  );
  if (!forge) return undefined;
  const forgeInstanceId = await forgeInstanceIdOf(sql, forge.baseUrl);
  if (forgeInstanceId === undefined) return undefined;
  const username = row.username.toLowerCase();
  return {
    userId,
    username: row.username,
    name: row.name,
    image: row.image,
    forgeInstanceId,
    baseUrl: trimSlashes(forge.baseUrl),
    forgeUserId: Number(row.accountId),
    admin: forge.oauth.admins.some((a) => a.toLowerCase() === username),
  };
}

type Candidate = {
  id: string;
  externalId: string;
  path: string;
  secretRef: string;
};

/** The user's role on one Project, read now with the Project's Bot User token. */
async function readRole(
  access: ForgeAccess,
  viewer: Viewer,
  project: Pick<Candidate, "externalId" | "secretRef">,
): Promise<number | undefined> {
  if (viewer.admin) return accessLevels.owner;
  const token = access.env[project.secretRef];
  if (token === undefined) return undefined;
  const member = await gitlabClient(viewer.baseUrl, token, {
    fetch: access.fetch,
    signal: AbortSignal.timeout(forgeLookupMs),
  }).member(Number(project.externalId), viewer.forgeUserId);
  if (member.ok) return member.value.access_level;
  return member.status === 404 ? 0 : undefined;
}

/**
 * Reads the viewer's role on each enabled Project and stores the result. A
 * Project the Forge does not answer for keeps its last row, every other one
 * follows the answer, and the list stays due for another read. Each read
 * takes a number from the database before it asks the Forge, so a read that
 * began before the last stored one changes nothing, whatever the replicas'
 * clocks say.
 */
async function refresh(
  deps: AccessDeps,
  viewer: Viewer,
  startedAt: Date,
  onRead?: (read: number) => void,
) {
  const { sql } = deps;
  const [begun] = await sql<{ read: number }[]>`
    update auth_user set access_reads_begun = access_reads_begun + 1
    where id = ${viewer.userId}
    returning access_reads_begun::int as read`;
  const read = begun?.read ?? 0;
  onRead?.(read);
  const candidates = await sql<Candidate[]>`
    select p.id, p.external_id as "externalId", p.path,
           c.secret_ref as "secretRef"
    from project p join forge_credential c on c.id = p.credential_id
    where p.forge_instance_id = ${viewer.forgeInstanceId} and p.enabled
    order by p.path`;
  const roles = new Map<string, number>();
  const unanswered: string[] = [];
  await forEachConcurrent(candidates, lookups, async (project) => {
    const level = await readRole(deps.forge, viewer, project);
    if (level === undefined) unanswered.push(project.id);
    else if (level >= viewLevel) roles.set(project.id, level);
  });
  if (unanswered.length > 0)
    console.error(
      `web: the Forge did not answer for ${unanswered.length} Projects of ${viewer.username}; keeping their last rows`,
    );
  await sql.begin(async (tx) => {
    const [user] = await tx<{ stored: number }[]>`
      select access_read_stored::int as stored from auth_user
      where id = ${viewer.userId} for update`;
    if ((user?.stored ?? 0) >= read) return;
    await tx`
      delete from web_project_access
      where user_id = ${viewer.userId}
        and project_id <> all(${unanswered}::bigint[])`;
    for (const [projectId, level] of roles)
      await tx`
        insert into web_project_access (user_id, project_id, access_level)
        values (${viewer.userId}, ${projectId}, ${level})
        on conflict (user_id, project_id)
        do update set access_level = excluded.access_level`;
    // Only a complete read makes the list fresh; every applied read fences.
    await tx`
      update auth_user set access_read_stored = ${read},
        access_checked_at = ${unanswered.length === 0 ? startedAt : sql`access_checked_at`}
      where id = ${viewer.userId}`;
  });
}

type InFlightRefresh = {
  seenSeq: number;
  /** Stored in the database before this resolves, so another caller may see it first. */
  read: Promise<number | undefined>;
  promise: Promise<void>;
};

const inFlightByDeps = new WeakMap<AccessDeps, Map<string, InFlightRefresh>>();

async function refreshOnce(
  deps: AccessDeps,
  viewer: Viewer,
  seenSeq: number,
  startedAt: Date,
): Promise<void> {
  let byUser = inFlightByDeps.get(deps);
  if (byUser === undefined) {
    byUser = new Map();
    inFlightByDeps.set(deps, byUser);
  }
  const existing = byUser.get(viewer.userId);
  if (existing !== undefined) {
    // Join only if no sign-in invalidated the user's access since the refresh began.
    if (seenSeq === existing.seenSeq || seenSeq === (await existing.read))
      return existing.promise;
    // Another caller may have replaced it during the wait.
    if (byUser.has(viewer.userId) && byUser.get(viewer.userId) !== existing)
      return refreshOnce(deps, viewer, seenSeq, startedAt);
  }
  const map = byUser;
  const read = Promise.withResolvers<number | undefined>();
  const entry: InFlightRefresh = {
    seenSeq,
    read: read.promise,
    promise: Promise.resolve(),
  };
  entry.promise = refresh(deps, viewer, startedAt, read.resolve).finally(() => {
    read.resolve(undefined);
    if (map.get(viewer.userId) === entry) map.delete(viewer.userId);
  });
  map.set(viewer.userId, entry);
  return entry.promise;
}

/**
 * The enabled Projects the viewer may see, by path. The list is read from the
 * Forge on the first request after sign-in and then every ten minutes.
 */
export async function visibleProjects(
  deps: AccessDeps,
  viewer: Viewer,
  now = new Date(),
): Promise<VisibleProject[]> {
  const { sql } = deps;
  const [user] = await sql<{ checkedAt: Date | null; readsBegun: number }[]>`
    select access_checked_at as "checkedAt",
           access_reads_begun::int as "readsBegun"
    from auth_user
    where id = ${viewer.userId}`;
  const checkedAt = user?.checkedAt?.getTime();
  if (checkedAt === undefined || now.getTime() - checkedAt > accessTtlMs)
    await refreshOnce(deps, viewer, user?.readsBegun ?? 0, now);
  const rows = await sql<
    { id: string; externalId: string; path: string; accessLevel: number }[]
  >`
    select p.id, p.external_id as "externalId", p.path,
           w.access_level as "accessLevel"
    from web_project_access w join project p on p.id = w.project_id
    where w.user_id = ${viewer.userId} and p.enabled
    order by p.path`;
  return rows.map((row) => ({
    id: Number(row.id),
    externalId: Number(row.externalId),
    path: row.path,
    accessLevel: row.accessLevel,
  }));
}

/** The viewer's role on one Project, read live: for changes. */
export async function liveRole(
  deps: AccessDeps,
  viewer: Viewer,
  projectId: number,
): Promise<number | undefined> {
  const [project] = await deps.sql<Candidate[]>`
    select p.id, p.external_id as "externalId", p.path,
           c.secret_ref as "secretRef"
    from project p join forge_credential c on c.id = p.credential_id
    where p.id = ${projectId} and p.forge_instance_id = ${viewer.forgeInstanceId}`;
  if (!project) return undefined;
  return readRole(deps.forge, viewer, project);
}

/**
 * The viewer's role on a group, read now through the Bot User of an enabled
 * Project below it, so inherited roles count. A group with no such Project,
 * or one the Bot User cannot see, gives no role: only admins change it.
 */
export async function liveGroupRole(
  deps: AccessDeps,
  viewer: Viewer,
  groupPath: string,
): Promise<number | undefined> {
  if (viewer.admin) return accessLevels.owner;
  const [project] = await deps.sql<{ secretRef: string }[]>`
    select c.secret_ref as "secretRef"
    from project p join forge_credential c on c.id = p.credential_id
    where p.forge_instance_id = ${viewer.forgeInstanceId} and p.enabled
      and starts_with(p.path, ${`${groupPath}/`})
    order by p.id limit 1`;
  const token = project && deps.forge.env[project.secretRef];
  if (token === undefined) return project ? undefined : 0;
  const member = await gitlabClient(viewer.baseUrl, token, {
    fetch: deps.forge.fetch,
    signal: AbortSignal.timeout(forgeLookupMs),
  }).groupMember(groupPath, viewer.forgeUserId);
  if (member.ok) return member.value.access_level;
  return member.status === 404 || member.status === 403 ? 0 : undefined;
}

const groupRoleCache = new Map<string, { level: number; at: number }>();

/**
 * The viewer's roles on groups, for showing what they may change: answers
 * are kept as long as the Project list. A change reads the role again.
 */
export async function groupRoles(
  deps: AccessDeps,
  viewer: Viewer,
  groupPaths: string[],
  now = new Date(),
): Promise<Map<string, number | undefined>> {
  const roles = new Map<string, number | undefined>();
  const due: string[] = [];
  for (const path of new Set(groupPaths)) {
    const cached = groupRoleCache.get(`${viewer.userId}:${path}`);
    if (cached && now.getTime() - cached.at <= accessTtlMs)
      roles.set(path, cached.level);
    else due.push(path);
  }
  await forEachConcurrent(due, lookups, async (path) => {
    const level = await liveGroupRole(deps, viewer, path);
    roles.set(path, level);
    if (level !== undefined)
      groupRoleCache.set(`${viewer.userId}:${path}`, {
        level,
        at: now.getTime(),
      });
  });
  if (groupRoleCache.size > 10_000) groupRoleCache.clear();
  return roles;
}

/** Every group above the Projects' paths, outermost first. */
export function groupsAbove(projects: Pick<VisibleProject, "path">[]) {
  const groups = new Set<string>();
  for (const { path } of projects) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++)
      groups.add(parts.slice(0, i).join("/"));
  }
  return [...groups].sort(
    (a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b),
  );
}
