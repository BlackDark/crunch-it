import { trimSlashes } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { changeRequestUrl } from "../publishing/forge-context.ts";
import { silentSkip } from "../scheduling/stop-reasons.ts";
import { modelCallGroups } from "../usage/model-usage.ts";
import { authorFilter } from "../usage/usage.ts";
import { editLevel, type VisibleProject } from "./access.ts";
import { needsAttention } from "./attention.ts";

export const changeRequestSorts = [
  "cost",
  "total",
  "runs",
  "findings",
  "last",
  "author",
] as const;
export type ChangeRequestSort = (typeof changeRequestSorts)[number];
/** `unknown` is a Change Request only comments were received for. */
export const changeRequestStates = [
  "opened",
  "merged",
  "closed",
  "locked",
  "unknown",
] as const;

/** Rows per page of every web list; the browser-paged ones use the same. */
export const pageSize = 25;

/** Correlated cost and lower-bound columns for a `run r` select. */
export const runCostColumns = (sql: Sql) => sql`
  coalesce((select sum(cost) from model_call where run_id = r.id), 0)::float8 as cost,
  coalesce((select bool_or(cost is null) from model_call where run_id = r.id), false)
    as "costIsLowerBound"`;

/** Findings people see: pending and retired ones are left out, as on Usage. */
const published = ["open", "fixed", "dismissed"] as const;

/**
 * States in which `run.error` survives from an earlier attempt: it is never
 * cleared, so it belongs to the Run's end only when the Run failed, waits for
 * a retry, or stopped at a cap, which stores the cap it reached.
 */
const errorOfEarlierAttempt = new Set([
  "completed",
  "skipped",
  "cancelled",
  "superseded",
  "running",
  "publishing",
]);

export type ChangeRequestQuery = {
  since: Date;
  until: Date;
  project?: number;
  state?: (typeof changeRequestStates)[number];
  /** Matched against the title, case ignored. */
  search?: string;
  /** Only Change Requests this user opened; `null` for an unknown author. */
  author?: string | null;
  /**
   * Projects whose authors the viewer may see; none when `showAuthors` is
   * off. Other rows carry no author and sort as if they had none.
   */
  authorProjects: number[];
  sort: ChangeRequestSort;
  desc: boolean;
  page: number;
  /** Count silent skips as Runs too; without, a Change Request with only those is left out. */
  silent?: boolean;
};

const shownAuthor = (sql: Sql, authorProjects: number[]) =>
  sql`case when p.id = any(${authorProjects}) then cr.author_username end`;

const orderBy = (sql: Sql, query: ChangeRequestQuery) => {
  const column = {
    cost: sql`ranged.cost`,
    total: sql`totals.total`,
    runs: sql`ranged.runs`,
    findings: sql`coalesce(found.findings, 0)`,
    last: sql`totals.last_run`,
    // Hidden authors sort with the unknown ones, so the order reveals none.
    author: sql`lower(${shownAuthor(sql, query.authorProjects)})`,
  }[query.sort];
  // The id breaks ties, so a page never repeats or skips a row.
  return query.desc
    ? sql`${column} desc nulls last, cr.id desc`
    : sql`${column} asc nulls last, cr.id asc`;
};

/**
 * The Change Requests of the visible Projects with a Run created in
 * `[since, until)`, with their cost in the range and in total, one page of
 * {@link pageSize} rows. Costs in range add up to the Projects' spend on
 * Usage for the same range.
 */
export async function changeRequestList(
  sql: Sql,
  projects: VisibleProject[],
  query: ChangeRequestQuery,
) {
  const ids = projects
    .filter((p) => query.project === undefined || p.id === query.project)
    .map((p) => p.id);
  const pattern =
    query.search === undefined || query.search.trim() === ""
      ? undefined
      : `%${query.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const counted = query.silent ? sql`true` : sql`not ${silentSkip(sql)}`;
  const rows = await sql<
    {
      id: string;
      iid: number;
      title: string | null;
      state: string | null;
      projectId: string;
      projectPath: string;
      runs: number;
      findings: number;
      cost: number;
      costIsLowerBound: boolean;
      totalCost: number;
      totalIsLowerBound: boolean;
      lastRunAt: Date;
      author: string | null;
      authorShown: boolean;
      count: number;
    }[]
  >`
    with selected as (
      select r.id, r.change_request_id
      from run r join change_request cr on cr.id = r.change_request_id
      where cr.project_id = any(${ids})
        and r.created_at >= ${query.since} and r.created_at < ${query.until}
        and ${counted}
    ), ranged as (
      select s.change_request_id as id, count(*)::int as runs,
        coalesce(sum(c.cost), 0)::float8 as cost,
        coalesce(bool_or(c.unpriced), false) as unpriced
      from selected s
      left join (
        select run_id, sum(cost) as cost, bool_or(cost is null) as unpriced
        from model_call where run_id in (select id from selected)
        group by run_id
      ) c on c.run_id = s.id
      group by s.change_request_id
    ), totals as (
      select r.change_request_id as id, max(r.created_at) as last_run,
        coalesce(sum(mc.cost), 0)::float8 as total,
        coalesce(bool_or(mc.cost is null) filter (where mc.id is not null), false)
          as unpriced
      from run r left join model_call mc on mc.run_id = r.id
      where r.change_request_id in (select id from ranged) and ${counted}
      group by r.change_request_id
    ), found as (
      select s.change_request_id as id, count(*)::int as findings
      from finding f join selected s on s.id = f.first_run_id
      where f.state in ${sql(published)}
      group by s.change_request_id
    )
    select cr.id, cr.iid, cr.title, cr.state, p.id as "projectId",
      p.path as "projectPath", ranged.runs,
      coalesce(found.findings, 0)::int as findings, ranged.cost,
      ranged.unpriced as "costIsLowerBound", totals.total as "totalCost",
      totals.unpriced as "totalIsLowerBound", totals.last_run as "lastRunAt",
      ${shownAuthor(sql, query.authorProjects)} as author,
      p.id = any(${query.authorProjects}) as "authorShown",
      count(*) over ()::int as count
    from ranged
    join totals on totals.id = ranged.id
    join change_request cr on cr.id = ranged.id
    join project p on p.id = cr.project_id
    left join found on found.id = ranged.id
    where ${
      query.state === undefined
        ? sql`true`
        : query.state === "unknown"
          ? sql`cr.state is null`
          : sql`cr.state = ${query.state}`
    }
      and ${pattern === undefined ? sql`true` : sql`cr.title ilike ${pattern}`}
      and ${authorFilter(sql, query)}
    order by ${orderBy(sql, query)}
    limit ${pageSize} offset ${(query.page - 1) * pageSize}`;
  return {
    total: rows[0]?.count ?? 0,
    pageSize,
    rows: rows.map(
      ({ count: _, id, projectId, author, authorShown, ...row }) => ({
        ...row,
        id: Number(id),
        projectId: Number(projectId),
        // Absent where the viewer may not see it; `null` when unknown.
        ...(authorShown ? { author } : {}),
      }),
    ),
  };
}

/**
 * One visible Change Request: cost, cost per model and Purpose, Runs,
 * Findings, and its author where the viewer may see authors.
 */
export async function changeRequestDetail(
  sql: Sql,
  projects: VisibleProject[],
  id: number,
  authorProjects: number[] = [],
) {
  const [row] = await sql<
    {
      id: string;
      iid: number;
      title: string | null;
      state: string | null;
      projectId: string;
      projectPath: string;
      baseUrl: string;
      author: string | null;
    }[]
  >`
    select cr.id, cr.iid, cr.title, cr.state, cr.author_username as author,
      p.id as "projectId",
      p.path as "projectPath", fi.base_url as "baseUrl"
    from change_request cr
    join project p on p.id = cr.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where cr.id = ${id} and cr.project_id = any(${projects.map((p) => p.id)})`;
  if (!row) return undefined;
  const [runs, findings, models, pairs] = await Promise.all([
    sql<
      {
        id: string;
        kind: string;
        state: string;
        stopReason: string | null;
        createdAt: Date;
        finishedAt: Date | null;
        cost: number;
        costIsLowerBound: boolean;
        findings: number;
      }[]
    >`
      select r.id, r.kind, r.state, r.stop_reason as "stopReason",
        r.created_at as "createdAt", r.finished_at as "finishedAt",
        ${runCostColumns(sql)},
        (select count(*) from finding f where f.first_run_id = r.id
          and f.state in ${sql(published)})::int as findings
      from run r where r.change_request_id = ${id}
      order by r.created_at desc, r.id desc`,
    sql<{ state: string; count: number }[]>`
      select state, count(*)::int as count from finding
      where change_request_id = ${id} and state in ${sql(published)}
      group by state`,
    modelCallGroups(sql, sql`cr.id = ${id}`, "model"),
    modelCallGroups(sql, sql`cr.id = ${id}`, "model_purpose"),
  ]);
  const byState = Object.fromEntries(findings.map((f) => [f.state, f.count]));
  return {
    id: Number(row.id),
    iid: row.iid,
    title: row.title,
    state: row.state,
    project: { id: Number(row.projectId), path: row.projectPath },
    ...(authorProjects.includes(Number(row.projectId))
      ? { author: row.author }
      : {}),
    forgeUrl: changeRequestUrl(row.baseUrl, row.projectPath, row.iid),
    totalCost: models.reduce((sum, m) => sum + m.cost_usd, 0),
    totalIsLowerBound: models.some((m) => m.cost_is_lower_bound),
    findings: {
      open: byState.open ?? 0,
      fixed: byState.fixed ?? 0,
      dismissed: byState.dismissed ?? 0,
    },
    runs: runs.map((run) => ({ ...run, id: Number(run.id) })),
    models,
    pairs,
  };
}

/**
 * One visible Run. The raw error only for Maintainers and admins, labelled
 * when it can only be from an earlier attempt.
 */
export async function runDetail(
  sql: Sql,
  projects: VisibleProject[],
  id: number,
) {
  const [run] = await sql<
    {
      id: string;
      kind: string;
      state: string;
      stopReason: string | null;
      attempt: number;
      maxAttempts: number;
      createdAt: Date;
      startedAt: Date | null;
      finishedAt: Date | null;
      error: string | null;
      attention: boolean;
      acknowledgedAt: Date | null;
      acknowledgedBy: string | null;
      changeRequestId: string;
      iid: number;
      title: string | null;
      projectId: string;
      projectPath: string;
    }[]
  >`
    select r.id, r.kind, r.state, r.stop_reason as "stopReason", r.attempt,
      r.max_attempts as "maxAttempts", r.created_at as "createdAt",
      r.started_at as "startedAt", r.finished_at as "finishedAt", r.error,
      ${needsAttention(sql)} as attention, r.acknowledged_at as "acknowledgedAt",
      r.acknowledged_by as "acknowledgedBy",
      cr.id as "changeRequestId", cr.iid, cr.title, p.id as "projectId",
      p.path as "projectPath"
    from run r
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    where r.id = ${id} and p.id = any(${projects.map((p) => p.id)})`;
  if (!run) return undefined;
  const project = projects.find((p) => p.id === Number(run.projectId));
  const seesErrors = (project?.accessLevel ?? 0) >= editLevel;
  const [triggers, findings, models, pairs] = await Promise.all([
    sql<{ kind: string }[]>`
      select kind from run_trigger where run_id = ${id} order by id`,
    sql<
      {
        id: string;
        title: string | null;
        severity: string;
        category: string;
        state: string;
        path: string;
        line: number;
      }[]
    >`
      select id, title, severity, category, state, path, start_line as line
      from finding where first_run_id = ${id} and state in ${sql(published)}
      order by id`,
    modelCallGroups(sql, sql`r.id = ${id}`, "model"),
    modelCallGroups(sql, sql`r.id = ${id}`, "model_purpose"),
  ]);
  const { error, changeRequestId, iid, title, projectId, projectPath } = run;
  return {
    id: Number(run.id),
    kind: run.kind,
    state: run.state,
    stopReason: run.stopReason,
    attempt: run.attempt,
    maxAttempts: run.maxAttempts,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    /** The last attempt's: `started_at` is overwritten by each attempt. */
    durationMs:
      run.startedAt && run.finishedAt
        ? run.finishedAt.getTime() - run.startedAt.getTime()
        : null,
    triggers: triggers.map((t) => t.kind),
    error: seesErrors && error !== null ? error : null,
    errorFromEarlierAttempt: errorOfEarlierAttempt.has(run.state),
    /** Set for a Run that needs attention: who acknowledged it, and whether this viewer may. */
    attention: run.attention
      ? {
          acknowledgedAt: run.acknowledgedAt,
          acknowledgedBy: run.acknowledgedBy,
          canAcknowledge: seesErrors,
        }
      : null,
    changeRequest: { id: Number(changeRequestId), iid, title },
    project: { id: Number(projectId), path: projectPath },
    findings: findings.map((f) => ({ ...f, id: Number(f.id) })),
    totalCost: models.reduce((sum, m) => sum + m.cost_usd, 0),
    totalIsLowerBound: models.some((m) => m.cost_is_lower_bound),
    models,
    pairs,
  };
}

/** A visible Project's link on the Forge and its ten newest Runs, silent skips left out. */
export async function projectDetail(
  sql: Sql,
  projects: VisibleProject[],
  id: number,
) {
  const project = projects.find((p) => p.id === id);
  if (!project) return undefined;
  const [forge] = await sql<{ baseUrl: string }[]>`
    select fi.base_url as "baseUrl" from project p
    join forge_instance fi on fi.id = p.forge_instance_id where p.id = ${id}`;
  const runs = await sql<
    {
      id: string;
      kind: string;
      state: string;
      stopReason: string | null;
      createdAt: Date;
      changeRequestId: string;
      iid: number;
      title: string | null;
      cost: number;
      costIsLowerBound: boolean;
    }[]
  >`
    select r.id, r.kind, r.state, r.stop_reason as "stopReason",
      r.created_at as "createdAt", cr.id as "changeRequestId", cr.iid, cr.title,
      ${runCostColumns(sql)}
    from run r join change_request cr on cr.id = r.change_request_id
    where cr.project_id = ${id} and not ${silentSkip(sql)}
    order by r.created_at desc, r.id desc limit 10`;
  return {
    id: project.id,
    path: project.path,
    canEdit: project.accessLevel >= editLevel,
    forgeUrl: `${trimSlashes(forge?.baseUrl ?? "")}/${project.path}`,
    runs: runs.map(({ id: runId, changeRequestId, ...run }) => ({
      ...run,
      id: Number(runId),
      changeRequestId: Number(changeRequestId),
    })),
  };
}

/**
 * The authors of Change Requests with a Run in `[since, until)` in the given
 * Projects, for the author filter, and whether any has no known author.
 */
export async function authorList(
  sql: Sql,
  projectIds: number[],
  since: Date,
  until: Date,
) {
  const rows = await sql<{ author: string | null }[]>`
    select distinct cr.author_username as author
    from run r join change_request cr on cr.id = r.change_request_id
    where cr.project_id = any(${projectIds})
      and r.created_at >= ${since} and r.created_at < ${until}`;
  return {
    authors: rows
      .flatMap((row) => (row.author === null ? [] : [row.author]))
      .sort((a, b) => a.localeCompare(b)),
    unknown: rows.some((row) => row.author === null),
  };
}
