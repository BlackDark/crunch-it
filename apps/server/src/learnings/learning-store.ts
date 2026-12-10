import type { LearningCaps, Result } from "@crunch-it/core";
import type postgres from "postgres";
import type { Sql } from "../db/client.ts";

type Db = Sql | postgres.TransactionSql;

/** A transaction of its own, or a savepoint inside the caller's. */
function atomic<T>(db: Db, work: (tx: postgres.TransactionSql) => Promise<T>) {
  return (
    "savepoint" in db
      ? (db as postgres.TransactionSql).savepoint(work)
      : (db as Sql).begin(work)
  ) as Promise<T>;
}

/** A Project, by its row and its current path on its Forge. */
export type LearningTarget = {
  forgeInstanceId: number;
  projectId: number;
  projectPath: string;
};
/** A group on a Forge; its Learnings reach every Project below its path. */
export type GroupTarget = { forgeInstanceId: number; groupPath: string };

export type LearningState = "pending" | "active" | "disabled" | "expired";
export type LearningSource = "command" | "finding" | "cli" | "web";

export type Learning = {
  id: number;
  scope: "project" | "group";
  groupPath: string | null;
  text: string;
  state: LearningState;
  author: string;
  createdAt: Date;
  confirmedAt: Date | null;
  lastAppliedAt: Date | null;
};

export type ListedLearning = Learning & {
  /** Active, but not applied (or confirmed) in the last 90 days. */
  stale: boolean;
};

export type NewLearning = {
  text: string;
  /** Active at once (a Maintainer or the CLI), otherwise pending. */
  active: boolean;
  source: LearningSource;
  author: string;
  sourceEventId?: number;
  sourceFindingId?: number;
};

export type LearningRefusal =
  | { kind: "unknown" }
  | { kind: "not_pending"; state: LearningState }
  | { kind: "cap"; cap: "active" | "active bytes" | "pending"; limit: number };

/** Refusals of the edits only the web app makes. */
export type EditRefusal =
  | LearningRefusal
  /** The Learning is in a state the change does not apply to. */
  | { kind: "wrong_state"; state: LearningState }
  | { kind: "not_above"; groupPath: string };

/** Pending Learnings expire this long after creation, when Learnings are read. */
export const pendingDays = 30;
/** An active Learning not applied for this long is listed as stale. */
export const staleDays = 90;

const columns = (db: Db) => db`
  id::int, scope, group_path as "groupPath", text, state, author,
  created_at as "createdAt", confirmed_at as "confirmedAt",
  last_applied_at as "lastAppliedAt"`;

export async function expirePending(db: Db) {
  await db`
    update learning set state = 'expired', updated_at = now()
    where state = 'pending'
      and created_at < now() - ${pendingDays}::int * interval '1 day'`;
}

/** Learnings of the Project, or of a group above its current path. */
const reaching = (db: Db, target: LearningTarget) => db`
  (project_id = ${target.projectId}
    or (scope = 'group' and forge_instance_id = ${target.forgeInstanceId}
      and starts_with(${target.projectPath}, group_path || '/')))`;

const isGroup = (owner: LearningTarget | GroupTarget): owner is GroupTarget =>
  "groupPath" in owner;

/** Serialises cap checks per Project; a group has no row, so it takes an advisory lock. */
async function lockOwner(tx: Db, owner: LearningTarget | GroupTarget) {
  if (isGroup(owner))
    await tx`select pg_advisory_xact_lock(hashtext(${`learning:${owner.forgeInstanceId}:${owner.groupPath}`}))`;
  else
    await tx`select id from project where id = ${owner.projectId} for update`;
}

async function capRefusal(
  tx: Db,
  owner: LearningTarget | GroupTarget,
  caps: LearningCaps,
  next: { state: "active" | "pending"; bytes: number },
): Promise<LearningRefusal | undefined> {
  if (next.state === "pending") {
    if (isGroup(owner)) return undefined;
    const [pending] = await tx<{ count: number }[]>`
      select count(*)::int as count from learning
      where project_id = ${owner.projectId} and state = 'pending'`;
    return (pending?.count ?? 0) >= caps.maxPending
      ? { kind: "cap", cap: "pending", limit: caps.maxPending }
      : undefined;
  }
  // The CLI adds group Learnings without a cap; a Run then takes what fits.
  if (isGroup(owner)) return undefined;
  const [active] = await tx<{ count: number; bytes: number }[]>`
    select count(*)::int as count, coalesce(sum(octet_length(text)), 0)::int as bytes
    from learning where state = 'active' and ${reaching(tx, owner)}`;
  if ((active?.count ?? 0) >= caps.maxActive)
    return { kind: "cap", cap: "active", limit: caps.maxActive };
  if ((active?.bytes ?? 0) + next.bytes > caps.maxActiveBytes)
    return { kind: "cap", cap: "active bytes", limit: caps.maxActiveBytes };
  return undefined;
}

async function insert(
  tx: Db,
  owner: LearningTarget | GroupTarget,
  learning: NewLearning,
) {
  const group = isGroup(owner);
  const [row] = await tx<Learning[]>`
    insert into learning (forge_instance_id, scope, project_id, group_path, text,
      state, source, source_event_id, source_finding_id, author, confirmed_by,
      confirmed_at)
    values (${owner.forgeInstanceId}, ${group ? "group" : "project"},
      ${group ? null : owner.projectId}, ${group ? owner.groupPath : null},
      ${learning.text}, ${learning.active ? "active" : "pending"},
      ${learning.source}, ${learning.sourceEventId ?? null},
      ${learning.sourceFindingId ?? null}, ${learning.author},
      ${learning.active ? learning.author : null},
      ${learning.active ? tx`now()` : null})
    returning ${columns(tx)}`;
  return row as Learning;
}

/** The Learning a source event or Finding already created, so a retry never creates a second. */
async function fromSource(tx: Db, learning: NewLearning) {
  if (
    learning.sourceEventId === undefined &&
    learning.sourceFindingId === undefined
  )
    return undefined;
  const [row] = await tx<Learning[]>`
    select ${columns(tx)} from learning
    where source_event_id = ${learning.sourceEventId ?? null}
       or source_finding_id = ${learning.sourceFindingId ?? null}`;
  return row;
}

/**
 * Creates a Learning under a lock on its owner, after expiry and within the
 * caps. A source event or Finding yields at most one Learning.
 */
export function addLearning(
  db: Db,
  owner: LearningTarget | GroupTarget,
  learning: NewLearning,
  caps: LearningCaps,
): Promise<Result<Learning, LearningRefusal>> {
  return atomic(db, async (tx) => {
    await lockOwner(tx, owner);
    await expirePending(tx);
    const existing = await fromSource(tx, learning);
    if (existing) return { ok: true as const, value: existing };
    const refusal = await capRefusal(tx, owner, caps, {
      state: learning.active ? "active" : "pending",
      bytes: Buffer.byteLength(learning.text),
    });
    if (refusal) return { ok: false as const, error: refusal };
    return { ok: true as const, value: await insert(tx, owner, learning) };
  });
}

/** An agent proposal from a dismissed Finding: pending, one per Finding. */
export function proposeLearning(
  db: Db,
  target: LearningTarget,
  learning: NewLearning & { sourceFindingId: number },
  caps: LearningCaps,
) {
  return addLearning(db, target, { ...learning, active: false }, caps);
}

async function ownLearning(tx: Db, target: LearningTarget, id: number) {
  const [row] = await tx<{ state: LearningState; text: string }[]>`
    select state, text from learning
    where id = ${id} and project_id = ${target.projectId}
    for update`;
  return row;
}

/** A Maintainer confirms a pending Learning of the current Project. */
export function acceptLearning(
  db: Db,
  target: LearningTarget,
  id: number,
  by: string,
  caps: LearningCaps,
): Promise<Result<Learning, LearningRefusal>> {
  return atomic(db, async (tx) => {
    await lockOwner(tx, target);
    await expirePending(tx);
    const own = await ownLearning(tx, target, id);
    if (!own)
      return { ok: false as const, error: { kind: "unknown" as const } };
    if (own.state !== "pending")
      return {
        ok: false as const,
        error: { kind: "not_pending" as const, state: own.state },
      };
    const refusal = await capRefusal(tx, target, caps, {
      state: "active",
      bytes: Buffer.byteLength(own.text),
    });
    if (refusal) return { ok: false as const, error: refusal };
    const [row] = await tx<Learning[]>`
      update learning set state = 'active', confirmed_by = ${by},
        confirmed_at = now(), updated_at = now()
      where id = ${id}
      returning ${columns(tx)}`;
    return { ok: true as const, value: row as Learning };
  });
}

/** Disables one active or pending Learning of the current Project. */
export function forgetLearning(
  db: Db,
  target: LearningTarget,
  id: number,
): Promise<Result<Learning, LearningRefusal>> {
  return atomic(db, async (tx) => {
    await expirePending(tx);
    const own = await ownLearning(tx, target, id);
    if (!own)
      return { ok: false as const, error: { kind: "unknown" as const } };
    if (own.state !== "active" && own.state !== "pending")
      return {
        ok: false as const,
        error: { kind: "not_pending" as const, state: own.state },
      };
    const [row] = await tx<Learning[]>`
      update learning set state = 'disabled', updated_at = now()
      where id = ${id}
      returning ${columns(tx)}`;
    return { ok: true as const, value: row as Learning };
  });
}

/** Disables every active and pending Learning of the Project under one reset id. */
export function resetLearnings(db: Db, target: LearningTarget) {
  return atomic(db, async (tx) => {
    await expirePending(tx);
    const [reset] = await tx<{ id: number }[]>`
      select nextval('learning_reset_id')::int as id`;
    const resetId = reset?.id ?? 0;
    const rows = await tx`
      update learning set state_before_reset = state, state = 'disabled',
        reset_id = ${resetId}, updated_at = now()
      where project_id = ${target.projectId} and state in ('active', 'pending')
      returning id`;
    return { count: rows.length, resetId };
  });
}

/**
 * Returns each Learning of a reset to its state before it; a pending one
 * older than the expiry becomes expired, never active.
 */
export async function restoreReset(
  sql: Sql,
  resetId: number,
  projectId: number,
  caps: LearningCaps,
): Promise<{ restored: number; overCap: number }> {
  const rows = await sql<{ id: number }[]>`
    select id::int from learning
    where reset_id = ${resetId} and project_id = ${projectId}
      and state = 'disabled'
      and state_before_reset is not null
    order by coalesce(confirmed_at, created_at), id`;
  let restored = 0;
  let overCap = 0;
  for (const { id } of rows) {
    const back = await atomic(sql, async (tx) => {
      const row = await lockedLearning(tx, id, async () => {
        const [found] = await tx<(Reactivated & { before: LearningState })[]>`
          select forge_instance_id as "forgeInstanceId", project_id as "projectId",
                 text, state_before_reset as before
          from learning
          where id = ${id} and reset_id = ${resetId} and project_id = ${projectId}
          for update`;
        return found;
      });
      if (!row) return "gone";
      if (row.before === "active") {
        const refusal = await reactivationRefusal(tx, row, caps);
        if (refusal) return "over_cap";
      }
      await tx`
        update learning set
          state = case
            when state_before_reset = 'pending'
              and created_at < now() - ${pendingDays}::int * interval '1 day'
              then 'expired'::learning_state
            else state_before_reset end,
          state_before_reset = null, reset_id = null, updated_at = now()
        where id = ${id}`;
      return "restored";
    });
    if (back === "restored") restored++;
    if (back === "over_cap") overCap++;
  }
  return { restored, overCap };
}

type Reactivated = {
  forgeInstanceId: string;
  projectId: string | null;
  text: string;
};

/**
 * Takes the lock of the Learning's owner, then reads the row, so a state
 * read before a cap decision cannot be changed by a concurrent command.
 */
/**
 * The owner a web change was authorized for. A change refuses a Learning that
 * moved to another owner since, as an unknown id.
 */
export type LearningOwner = { projectId: number } | { groupPath: string };

const ownedBy = (db: Db, owner: LearningOwner | undefined) =>
  owner === undefined
    ? db`true`
    : "projectId" in owner
      ? db`l.project_id = ${owner.projectId}`
      : db`l.group_path = ${owner.groupPath}`;

async function lockedLearning<T extends Reactivated>(
  tx: postgres.TransactionSql,
  id: number,
  read: () => Promise<T | undefined>,
) {
  const [owner] = await tx<{ projectId: string | null }[]>`
    select project_id as "projectId" from learning where id = ${id}`;
  if (owner?.projectId)
    await tx`select id from project where id = ${owner.projectId} for update`;
  return read();
}

/** A Project Learning becoming active again checks the caps; a group one does not. */
async function reactivationRefusal(
  tx: postgres.TransactionSql,
  row: Reactivated,
  caps: LearningCaps,
) {
  if (row.projectId === null) return undefined;
  const [project] = await tx<{ path: string }[]>`
    select path from project where id = ${row.projectId}`;
  return capRefusal(
    tx,
    {
      forgeInstanceId: Number(row.forgeInstanceId),
      projectId: Number(row.projectId),
      projectPath: project?.path ?? "",
    },
    caps,
    { state: "active", bytes: Buffer.byteLength(row.text) },
  );
}

/** The CLI's enable and disable; enabling a Project Learning checks the caps. */
export function setLearningState(
  sql: Sql,
  id: number,
  state: "active" | "disabled",
  caps: LearningCaps,
  owner?: LearningOwner,
): Promise<Result<void, LearningRefusal>> {
  return atomic(sql, async (tx) => {
    const row = await lockedLearning(tx, id, async () => {
      const [found] = await tx<(Reactivated & { state: LearningState })[]>`
        select l.forge_instance_id as "forgeInstanceId",
               l.project_id as "projectId", l.text, l.state
        from learning l where l.id = ${id} and ${ownedBy(tx, owner)} for update`;
      return found;
    });
    if (!row)
      return { ok: false as const, error: { kind: "unknown" as const } };
    if (state === "active" && row.state !== "active") {
      const refusal = await reactivationRefusal(tx, row, caps);
      if (refusal) return { ok: false as const, error: refusal };
    }
    await tx`
      update learning set state = ${state}, updated_at = now(),
        confirmed_at = case when ${state} = 'active'
          then coalesce(confirmed_at, now()) else confirmed_at end
      where id = ${id}`;
    return { ok: true as const, value: undefined };
  });
}

/**
 * Replaces the text of a Learning that is not expired. An active Project
 * Learning checks the byte cap with its new text in place of the old.
 */
export function editLearning(
  sql: Sql,
  id: number,
  text: string,
  caps: LearningCaps,
  owner?: LearningOwner,
): Promise<Result<Learning, EditRefusal>> {
  return atomic(sql, async (tx) => {
    // The Project lock comes before any expiry write, as in acceptLearning.
    const row = await lockedLearning(tx, id, async () => {
      await expirePending(tx);
      const [found] = await tx<
        (Reactivated & { state: LearningState; path: string | null })[]
      >`
        select l.forge_instance_id as "forgeInstanceId",
               l.project_id as "projectId", l.text, l.state, p.path
        from learning l left join project p on p.id = l.project_id
        where l.id = ${id} and ${ownedBy(tx, owner)} for update of l`;
      return found;
    });
    if (!row)
      return { ok: false as const, error: { kind: "unknown" as const } };
    if (row.state === "expired")
      return {
        ok: false as const,
        error: { kind: "wrong_state" as const, state: row.state },
      };
    if (row.state === "active" && row.projectId !== null) {
      const target = {
        forgeInstanceId: Number(row.forgeInstanceId),
        projectId: Number(row.projectId),
        projectPath: row.path ?? "",
      };
      const [active] = await tx<{ bytes: number }[]>`
        select coalesce(sum(octet_length(text)), 0)::int as bytes
        from learning
        where state = 'active' and id <> ${id} and ${reaching(tx, target)}`;
      if ((active?.bytes ?? 0) + Buffer.byteLength(text) > caps.maxActiveBytes)
        return {
          ok: false as const,
          error: {
            kind: "cap" as const,
            cap: "active bytes" as const,
            limit: caps.maxActiveBytes,
          },
        };
    }
    const [updated] = await tx<Learning[]>`
      update learning set text = ${text}, updated_at = now()
      where id = ${id}
      returning ${columns(tx)}`;
    return { ok: true as const, value: updated as Learning };
  });
}

/**
 * Turns an active Project Learning into a Learning of a group above the
 * Project, so it reaches every Project below that group.
 */
export function promoteLearning(
  sql: Sql,
  id: number,
  groupPath: string,
  owner?: LearningOwner,
): Promise<Result<Learning, EditRefusal>> {
  return atomic(sql, async (tx) => {
    const row = await lockedLearning(tx, id, async () => {
      const [found] = await tx<
        (Reactivated & { state: LearningState; path: string | null })[]
      >`
        select l.forge_instance_id as "forgeInstanceId",
               l.project_id as "projectId", l.text, l.state, p.path
        from learning l left join project p on p.id = l.project_id
        where l.id = ${id} and ${ownedBy(tx, owner)} for update of l`;
      return found;
    });
    if (!row || row.projectId === null)
      return { ok: false as const, error: { kind: "unknown" as const } };
    if (row.state !== "active")
      return {
        ok: false as const,
        error: { kind: "wrong_state" as const, state: row.state },
      };
    if (!(row.path ?? "").startsWith(`${groupPath}/`))
      return {
        ok: false as const,
        error: { kind: "not_above" as const, groupPath },
      };
    const [updated] = await tx<Learning[]>`
      update learning set scope = 'group', project_id = null,
        group_path = ${groupPath}, reset_id = null, state_before_reset = null,
        updated_at = now()
      where id = ${id}
      returning ${columns(tx)}`;
    return { ok: true as const, value: updated as Learning };
  });
}

/** The Project a reset belongs to; a reset only ever covers one. */
export async function resetProject(sql: Sql, resetId: number) {
  const [row] = await sql<{ projectId: string }[]>`
    select project_id as "projectId" from learning
    where reset_id = ${resetId} and project_id is not null limit 1`;
  return row ? Number(row.projectId) : undefined;
}

const order = (db: Db) => db`
  order by (scope = 'project'), length(group_path), state = 'pending',
    coalesce(confirmed_at, created_at), id`;

const stale = (db: Db) => db`
  state = 'active' and coalesce(last_applied_at, confirmed_at, created_at)
    < now() - ${staleDays}::int * interval '1 day' as stale`;

/** Active and pending Learnings that reach the Project, groups first. */
export async function listLearnings(
  sql: Db,
  target: LearningTarget,
): Promise<ListedLearning[]> {
  await expirePending(sql);
  return sql<ListedLearning[]>`
    select ${columns(sql)}, ${stale(sql)}
    from learning
    where state in ('active', 'pending') and ${reaching(sql, target)}
    ${order(sql)}`;
}

/** The Learnings of one group itself, every state. */
export async function listGroupLearnings(sql: Sql, group: GroupTarget) {
  await expirePending(sql);
  return sql<ListedLearning[]>`
    select ${columns(sql)}, ${stale(sql)} from learning
    where scope = 'group' and forge_instance_id = ${group.forgeInstanceId}
      and group_path = ${group.groupPath}
    order by id`;
}

/** Every Learning of one Project itself, every state. */
export async function listProjectLearnings(sql: Sql, target: LearningTarget) {
  await expirePending(sql);
  return sql<ListedLearning[]>`
    select ${columns(sql)}, ${stale(sql)} from learning
    where project_id = ${target.projectId}
    order by id`;
}

/**
 * The active Learnings a Run uses: group Learnings first, outermost group
 * first, then Project Learnings by oldest confirmation, up to the caps.
 */
export async function runLearnings(
  sql: Sql,
  target: LearningTarget,
  caps: LearningCaps,
) {
  await expirePending(sql);
  const active = await sql<Learning[]>`
    select ${columns(sql)} from learning
    where state = 'active' and ${reaching(sql, target)}
    order by (scope = 'project'), length(group_path), confirmed_at nulls last, id`;
  const learnings: Learning[] = [];
  let bytes = 0;
  for (const learning of active) {
    const size = Buffer.byteLength(learning.text);
    if (learnings.length >= caps.maxActive) break;
    if (bytes + size > caps.maxActiveBytes) continue;
    learnings.push(learning);
    bytes += size;
  }
  return { learnings, leftOut: active.length - learnings.length };
}

export async function markApplied(sql: Db, ids: number[]) {
  if (ids.length === 0) return;
  await sql`
    update learning set last_applied_at = now()
    where id = any(${ids}::bigint[]) and state = 'active'`;
}

export type OwnedLearning = ListedLearning & {
  /** The Project row of a Project Learning. */
  projectId: number | null;
  source: LearningSource;
  confirmedBy: string | null;
  updatedAt: Date;
  /** The reset that disabled it, while it can be restored. */
  resetId: number | null;
  /** Where it was proposed: the Change Request and, for one from a Finding, the Finding. */
  origin: {
    projectPath: string;
    changeRequestIid: number;
    finding: {
      title: string | null;
      severity: string;
      path: string;
      line: number;
    } | null;
  } | null;
};

/**
 * Every Learning of the Projects, in every state, and of every group above
 * one of their paths, newest change first.
 */
export async function learningsOf(
  sql: Sql,
  forgeInstanceId: number,
  projects: { id: number; path: string }[],
): Promise<OwnedLearning[]> {
  if (projects.length === 0) return [];
  await expirePending(sql);
  const ids = projects.map((p) => p.id);
  const paths = projects.map((p) => p.path);
  return sql<OwnedLearning[]>`
    with owned as (
      select ${columns(sql)}, ${stale(sql)}, project_id::int as "projectId",
             source, confirmed_by as "confirmedBy", updated_at as "updatedAt",
             reset_id::int as "resetId", source_finding_id, source_event_id
      from learning
      where project_id = any(${ids})
         or (scope = 'group' and forge_instance_id = ${forgeInstanceId}
           and exists (select from unnest(${paths}::text[]) as path
             where starts_with(path, group_path || '/')))
    )
    select owned.id, owned.scope, owned."groupPath", owned.text, owned.state,
           owned.author, owned."createdAt", owned."confirmedAt",
           owned."lastAppliedAt", owned.stale, owned."projectId", owned.source,
           owned."confirmedBy", owned."updatedAt", owned."resetId",
           case when cr.id is null then null else json_build_object(
             'projectPath', p.path,
             'changeRequestIid', cr.iid,
             'finding', case when f.id is null then null else json_build_object(
               'title', f.title, 'severity', f.severity,
               'path', f.path, 'line', f.start_line) end) end as origin
    from owned
    left join finding f on f.id = owned.source_finding_id
    left join event e on e.id = owned.source_event_id
    left join change_request cr on cr.id = coalesce(f.change_request_id, e.change_request_id)
    left join project p on p.id = cr.project_id
    order by owned."updatedAt" desc, owned.id desc`;
}
