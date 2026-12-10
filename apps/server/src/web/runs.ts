import type { Sql } from "../db/client.ts";
import type { runState } from "../db/schema.ts";
import { claimable, claimOrder, dueRuns } from "../scheduling/queue.ts";
import type { RunStopReason } from "../scheduling/stop-reasons.ts";
import { authorFilter } from "../usage/usage.ts";
import { editLevel, type VisibleProject } from "./access.ts";
import { pageSize } from "./change-requests.ts";

export const finishedStates = [
  "completed",
  "skipped",
  "cancelled",
  "superseded",
  "failed",
  "budget_exceeded",
] as const satisfies readonly (typeof runState.enumValues)[number][];
export type FinishedState = (typeof finishedStates)[number];

/** Runs that need a person: they failed, hit their budget or a cap refused them. */
const attentionStates = ["failed", "budget_exceeded"] as const;
const attentionStopReasons = [
  "daily_cap",
  "monthly_cap",
  "group_daily_cap",
  "group_monthly_cap",
  "hourly_cap",
] as const;
const attentionDays = 7;

const needsAttention = (sql: Sql) =>
  sql`(r.state in ${sql(attentionStates)} or r.stop_reason in ${sql(attentionStopReasons)})`;

/**
 * Why a Run waits. `worker`: `claimNext` could claim it now and it has a
 * position; `worker_lost`: its lease expired, and it is picked first;
 * `coalescing`, `retry` and `publish_wait`: its `not_before` has not come;
 * `blocked`: another Run of its Change Request goes first; `leased`: a worker
 * holds its Change Request.
 */
export type WaitingReason =
  | "worker"
  | "worker_lost"
  | "coalescing"
  | "retry"
  | "publish_wait"
  | "blocked"
  | "leased";

type ActiveRow = {
  id: string;
  kind: string;
  state: string;
  error: string | null;
  changeRequestId: string;
  iid: number;
  title: string | null;
  projectId: string;
  projectPath: string;
  leaseOwner: string | null;
  leased: boolean;
  due: boolean;
  position: number | null;
  blockedBy: string | null;
  elapsedMs: number | null;
  waitedMs: number;
  dueInMs: number;
  cost: number;
  costIsLowerBound: boolean;
};

/** Null while the Run runs on its worker. */
function waitingReason(row: ActiveRow): WaitingReason | null {
  if (row.state === "running" || row.state === "publishing") {
    if (row.leased) return null;
    if (row.state === "running" || row.leaseOwner !== null)
      return "worker_lost";
    return row.due ? "worker" : "publish_wait";
  }
  if (!row.due) return row.state === "retry_wait" ? "retry" : "coalescing";
  if (row.position !== null) return "worker";
  if (row.blockedBy !== null) return "blocked";
  return row.leased ? "leased" : "worker";
}

/** The worker's hostname: owners are `<hostname>:<pid>:<uuid>`. */
const hostnameOf = (owner: string | null) => owner?.split(":")[0] ?? null;

/**
 * Every non-terminal Run with its position in the order `claimNext` takes
 * them. Only the first claimable Run of a Change Request has a position: the
 * others wait behind it, since its claim takes the Change Request's lease.
 */
function activeRows(sql: Sql) {
  return sql<ActiveRow[]>`
    with candidate as (
      select r.id,
        row_number() over (partition by r.change_request_id order by ${claimOrder(sql)}) as nth,
        row_number() over (order by ${claimOrder(sql)}) as claim_order
      from run r join change_request cr on cr.id = r.change_request_id
      where ${claimable(sql)}
    ), positioned as (
      select id, row_number() over (order by claim_order)::int as position
      from candidate where nth = 1
    )
    select r.id, r.kind, r.state, r.error, r.change_request_id as "changeRequestId",
      cr.iid, cr.title, cr.project_id as "projectId", p.path as "projectPath",
      cr.lease_owner as "leaseOwner",
      coalesce(cr.lease_owner is not null and cr.lease_expires_at > now(), false) as leased,
      r.not_before <= now() as due, q.position,
      (select o.id from run o
        where o.change_request_id = r.change_request_id and o.id <> r.id
          and (o.state in ('running', 'publishing')
            or (o.state = 'retry_wait' and r.state = 'queued')
            or o.id in (select id from positioned))
        order by o.state in ('running', 'publishing') desc, o.id
        limit 1) as "blockedBy",
      (extract(epoch from now() - r.started_at) * 1000)::float8 as "elapsedMs",
      greatest(0, extract(epoch from now() - case
        when r.state in ('running', 'publishing') and cr.lease_expires_at is not null
          then cr.lease_expires_at
        else r.not_before end) * 1000)::float8 as "waitedMs",
      greatest(0, extract(epoch from r.not_before - now()) * 1000)::float8 as "dueInMs",
      coalesce((select sum(cost) from model_call where run_id = r.id), 0)::float8 as cost,
      coalesce((select bool_or(cost is null) from model_call where run_id = r.id), false)
        as "costIsLowerBound"
    from run r
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    left join positioned q on q.id = r.id
    where r.state in ('queued', 'retry_wait', 'running', 'publishing')
    order by q.position nulls last, r.not_before, r.id`;
}

/**
 * What runs and what waits, across every Forge. Runs of Projects the viewer
 * cannot see count towards positions and totals but show nothing else. The
 * worker's hostname and raw errors only for Maintainers and admins.
 */
export async function activeRuns(sql: Sql, projects: VisibleProject[]) {
  const levels = new Map(projects.map((p) => [p.id, p.accessLevel]));
  const running = [];
  const waiting = [];
  let runningElsewhere = 0;
  let waitingElsewhere = 0;
  let hiddenAhead = 0;
  for (const row of await activeRows(sql)) {
    const reason = waitingReason(row);
    const level = levels.get(Number(row.projectId));
    if (level === undefined) {
      if (reason === null) runningElsewhere++;
      else waitingElsewhere++;
      if (row.position !== null) hiddenAhead++;
      continue;
    }
    const maintains = level >= editLevel;
    const base = {
      id: Number(row.id),
      kind: row.kind,
      state: row.state,
      changeRequest: {
        id: Number(row.changeRequestId),
        iid: Number(row.iid),
        title: row.title,
      },
      project: { id: Number(row.projectId), path: row.projectPath },
    };
    if (reason === null) {
      running.push({
        ...base,
        worker: maintains ? hostnameOf(row.leaseOwner) : null,
        elapsedMs: row.elapsedMs,
        cost: row.cost,
        costIsLowerBound: row.costIsLowerBound,
      });
      continue;
    }
    const due = !["coalescing", "retry", "publish_wait"].includes(reason);
    waiting.push({
      ...base,
      reason,
      position: row.position,
      /** Runs of hidden Projects between this one and the visible Run before it. */
      hiddenAhead: row.position === null ? 0 : hiddenAhead,
      blockedBy: reason === "blocked" ? Number(row.blockedBy) : null,
      waitedMs: due ? row.waitedMs : null,
      dueInMs: due ? null : row.dueInMs,
      error: row.state === "retry_wait" && maintains ? row.error : null,
    });
    if (row.position !== null) hiddenAhead = 0;
  }
  running.sort((a, b) => (b.elapsedMs ?? 0) - (a.elapsedMs ?? 0));
  return { running, runningElsewhere, waiting, waitingElsewhere };
}

/**
 * The whole queue, hidden Projects included: Runs on a worker (by the
 * database clock, like the Running list), and the due
 * Runs with the oldest wait, defined as the metrics gauges define them.
 */
export async function queueSummary(sql: Sql, now: Date) {
  const [[running], due] = await Promise.all([
    sql<{ count: number }[]>`
      select count(*)::int as count
      from run r join change_request cr on cr.id = r.change_request_id
      where r.state in ('running', 'publishing') and cr.lease_expires_at > now()`,
    dueRuns(sql, now),
  ]);
  return {
    running: running?.count ?? 0,
    waiting: due.due,
    oldestWaitMs: due.oldest
      ? Math.max(0, now.getTime() - due.oldest.getTime())
      : null,
  };
}

export type FinishedQuery = {
  since: Date;
  until: Date;
  project?: number;
  state?: FinishedState;
  stopReason?: RunStopReason;
  attention: boolean;
  /** Only Runs of Change Requests this user opened; `null` for unknown. */
  author?: string | null;
  page: number;
};

type FinishedRow = {
  id: string;
  kind: string;
  state: string;
  stopReason: string | null;
  changeRequestId: string;
  iid: number;
  title: string | null;
  projectId: string;
  projectPath: string;
  createdAt: Date;
  finishedAt: Date | null;
  durationMs: number | null;
  cost: number;
  costIsLowerBound: boolean;
};

const finishedRow = ({
  id,
  changeRequestId,
  iid,
  title,
  projectId,
  projectPath,
  ...run
}: FinishedRow) => ({
  ...run,
  id: Number(id),
  changeRequest: { id: Number(changeRequestId), iid: Number(iid), title },
  project: { id: Number(projectId), path: projectPath },
});

const finishedColumns = (sql: Sql) => sql`
  r.id, r.kind, r.state, r.stop_reason as "stopReason",
  cr.id as "changeRequestId", cr.iid, cr.title, p.id as "projectId",
  p.path as "projectPath", r.created_at as "createdAt",
  r.finished_at as "finishedAt",
  (extract(epoch from r.finished_at - r.started_at) * 1000)::float8 as "durationMs",
  coalesce((select sum(cost) from model_call where run_id = r.id), 0)::float8 as cost,
  coalesce((select bool_or(cost is null) from model_call where run_id = r.id), false)
    as "costIsLowerBound"`;

/**
 * Finished Runs of the visible Projects created in `[since, until)`, newest
 * first, one page of {@link pageSize}.
 */
export async function finishedRuns(
  sql: Sql,
  projects: VisibleProject[],
  query: FinishedQuery,
) {
  const ids = projects
    .filter((p) => query.project === undefined || p.id === query.project)
    .map((p) => p.id);
  const rows = await sql<(FinishedRow & { count: number })[]>`
    select ${finishedColumns(sql)}, count(*) over ()::int as count
    from run r
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    where cr.project_id = any(${ids})
      and r.state in ${sql(query.state ? [query.state] : finishedStates)}
      and r.created_at >= ${query.since} and r.created_at < ${query.until}
      and ${query.stopReason ? sql`r.stop_reason = ${query.stopReason}` : sql`true`}
      and ${query.attention ? needsAttention(sql) : sql`true`}
      and ${authorFilter(sql, query)}
    order by r.created_at desc, r.id desc
    limit ${pageSize} offset ${(query.page - 1) * pageSize}`;
  return {
    total: rows[0]?.count ?? 0,
    pageSize,
    rows: rows.map(({ count: _, ...row }) => finishedRow(row)),
  };
}

/** The newest five Runs of the last seven days that need attention, and how many there are. */
export async function attentionRuns(
  sql: Sql,
  projects: VisibleProject[],
  now: Date,
) {
  const since = new Date(now.getTime() - attentionDays * 24 * 60 * 60 * 1000);
  const rows = await sql<(FinishedRow & { count: number })[]>`
    select ${finishedColumns(sql)}, count(*) over ()::int as count
    from run r
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    where cr.project_id = any(${projects.map((p) => p.id)})
      and r.created_at >= ${since} and ${needsAttention(sql)}
    order by r.created_at desc, r.id desc
    limit 5`;
  return {
    total: rows[0]?.count ?? 0,
    runs: rows.map(({ count: _, ...row }) => finishedRow(row)),
  };
}
