import type { Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { forgeInstanceIdOf } from "../db/forge-instance.ts";
import { runKind, runState } from "../db/schema.ts";
import { formatUsd } from "../publishing/status-render.ts";
import {
  type RunStopReason,
  runStopReasons,
  silentSkip,
  supersededStopReasons,
} from "../scheduling/stop-reasons.ts";

export const usageGroupings = ["project", "group", "day"] as const;
export type UsageGrouping = (typeof usageGroupings)[number];
export const usageFormats = ["table", "csv", "json"] as const;
export type UsageFormat = (typeof usageFormats)[number];

export type UsageQuery = {
  /** Base URL of the Forge; needed when the selection spans several. */
  forge?: string;
  group?: string;
  project?: string;
  /** Inclusive, over `run.created_at`. */
  since: Date;
  /** Exclusive. */
  until: Date;
  by?: UsageGrouping;
  /** Only Runs of these Project rows. */
  projectIds?: number[];
  /** Only Change Requests this user opened; `null` for those with no known author. */
  author?: string | null;
  /** Leave out silent skips, which the web app hides; `crunch-it usage` counts them. */
  withoutSilentSkips?: boolean;
};

const findingStates = ["open", "fixed", "dismissed"] as const;

type SupersededStopReason = (typeof supersededStopReasons)[number];
const isSupersededStopReason = (
  reason: RunStopReason,
): reason is SupersededStopReason =>
  (supersededStopReasons as readonly RunStopReason[]).includes(reason);

/** The fixed column set of `csv` and `json`, after `key`. */
export const usageColumns = [
  ...runKind.enumValues.map((kind) => `runs_${kind}` as const),
  ...runState.enumValues.map((state) => `runs_${state}` as const),
  ...runStopReasons
    .filter(
      (reason): reason is Exclude<RunStopReason, SupersededStopReason> =>
        !isSupersededStopReason(reason),
    )
    .map((reason) => `stop_${reason}` as const),
  "tokens_input",
  "tokens_output",
  "tokens_cache_read",
  "tokens_cache_write",
  "cost_usd",
  "cost_is_lower_bound",
  ...findingStates.map((state) => `findings_${state}` as const),
  "commands",
  "replies",
  ...supersededStopReasons.map((reason) => `stop_${reason}` as const),
] as const;

export type UsageRow = { key: string; cost_is_lower_bound: boolean } & Record<
  Exclude<(typeof usageColumns)[number], "cost_is_lower_bound">,
  number
>;

function emptyRow(key: string): UsageRow {
  const row: Record<string, unknown> = { key };
  for (const column of usageColumns) row[column] = 0;
  row.cost_is_lower_bound = false;
  return row as UsageRow;
}

/** Runs of one Forge whose path the selection matches, in any window. */
export function pathFilter(sql: Sql, query: UsageQuery) {
  if (query.project !== undefined)
    return sql`r.project_path = ${query.project}`;
  if (query.group !== undefined)
    return sql`starts_with(r.project_path, ${`${query.group}/`})`;
  return sql`true`;
}

/** The author part of a selection, over `cr` (change_request). */
export function authorFilter(sql: Sql, query: Pick<UsageQuery, "author">) {
  if (query.author === undefined) return sql`true`;
  if (query.author === null) return sql`cr.author_username is null`;
  return sql`lower(cr.author_username) = lower(${query.author})`;
}

/** The Forge a selection is on; an error when it spans several. */
export async function forgeOf(
  sql: Sql,
  query: UsageQuery,
): Promise<Result<number | undefined>> {
  if (query.forge !== undefined) {
    const id = await forgeInstanceIdOf(sql, query.forge);
    return id !== undefined
      ? { ok: true, value: id }
      : { ok: false, error: `unknown forge ${query.forge}` };
  }
  const forges = await sql<{ id: string; baseUrl: string }[]>`
    select distinct fi.id, fi.base_url as "baseUrl"
    from run r
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where ${pathFilter(sql, query)}
    order by fi.base_url`;
  if (forges.length > 1)
    return {
      ok: false,
      error: `the selection matches Runs on more than one Forge (${forges.map((f) => f.baseUrl).join(", ")}); choose one with --forge`,
    };
  const [forge] = forges;
  return { ok: true, value: forge ? Number(forge.id) : undefined };
}

function keyOf(sql: Sql, query: UsageQuery) {
  if (query.by === "project") return sql`r.project_path`;
  if (query.by === "day")
    return sql`to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD')`;
  if (query.by !== "group") return sql`'total'`;
  if (query.group === undefined) return sql`split_part(r.project_path, '/', 1)`;
  const below = sql`substr(r.project_path, ${query.group.length + 2})`;
  return sql`case when strpos(${below}, '/') = 0 then r.project_path
    else ${`${query.group}/`} || split_part(${below}, '/', 1) end`;
}

type Group = {
  key: string;
  kind: (typeof runKind.enumValues)[number];
  state: (typeof runState.enumValues)[number];
  stopReason: string | null;
  runs: number;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  cost: string | null;
  unpriced: boolean;
  open: string;
  fixed: string;
  dismissed: string;
  commands: string;
};

/** Shared `where` predicate over `r` (run), `cr` (change_request), and `p` (project). */
export function usageWhere(
  sql: Sql,
  forgeId: number,
  query: Omit<UsageQuery, "by">,
): ReturnType<Sql> {
  return sql`p.forge_instance_id = ${forgeId}
    and r.created_at >= ${query.since} and r.created_at < ${query.until}
    and ${pathFilter(sql, query)}
    and ${query.projectIds === undefined ? sql`true` : sql`p.id = any(${query.projectIds})`}
    and ${authorFilter(sql, query)}
    and ${query.withoutSilentSkips ? sql`not ${silentSkip(sql)}` : sql`true`}`;
}

/**
 * Cost and usage of the Runs a selection matches in `[since, until)`, one row
 * per `by` key, or one total row without `by`.
 */
export async function usageReport(
  sql: Sql,
  query: UsageQuery,
): Promise<Result<UsageRow[]>> {
  const forge = await forgeOf(sql, query);
  if (!forge.ok) return forge;
  const groups =
    forge.value === undefined
      ? []
      : await sql<Group[]>`
    with selected as (
      select r.id, r.kind, r.state, r.stop_reason, ${keyOf(sql, query)} as key
      from run r
      join change_request cr on cr.id = r.change_request_id
      join project p on p.id = cr.project_id
      where ${usageWhere(sql, forge.value, query)}
    ), calls as (
      select mc.run_id, sum(mc.input_tokens) as input,
             sum(mc.output_tokens) as output, sum(mc.cached_tokens) as cache_read,
             sum(mc.cache_write_tokens) as cache_write, sum(mc.cost) as cost,
             bool_or(mc.cost is null) as unpriced
      from model_call mc join selected s on s.id = mc.run_id
      group by mc.run_id
    ), findings as (
      select f.first_run_id as run_id,
             count(*) filter (where f.state = 'open') as open,
             count(*) filter (where f.state = 'fixed') as fixed,
             count(*) filter (where f.state = 'dismissed') as dismissed
      from finding f join selected s on s.id = f.first_run_id
      group by f.first_run_id
    ), commands as (
      select t.run_id, count(*) as commands
      from run_trigger t join selected s on s.id = t.run_id
      where t.kind = 'command'
      group by t.run_id
    )
    select s.key, s.kind, s.state, s.stop_reason as "stopReason",
           count(*)::int as runs,
           coalesce(sum(c.input), 0) as input, coalesce(sum(c.output), 0) as output,
           coalesce(sum(c.cache_read), 0) as "cacheRead",
           coalesce(sum(c.cache_write), 0) as "cacheWrite",
           sum(c.cost) as cost, coalesce(bool_or(c.unpriced), false) as unpriced,
           coalesce(sum(f.open), 0) as open, coalesce(sum(f.fixed), 0) as fixed,
           coalesce(sum(f.dismissed), 0) as dismissed,
           coalesce(sum(t.commands), 0) as commands
    from selected s
    left join calls c on c.run_id = s.id
    left join findings f on f.run_id = s.id
    left join commands t on t.run_id = s.id
    group by s.key, s.kind, s.state, s.stop_reason
    order by s.key`;
  const rows = new Map<string, UsageRow>();
  if (query.by === undefined) rows.set("total", emptyRow("total"));
  for (const group of groups) {
    const row = rows.get(group.key) ?? emptyRow(group.key);
    rows.set(group.key, row);
    add(row, group);
  }
  // numeric sums come back as text; adding them as floats leaves noise digits.
  for (const row of rows.values())
    row.cost_usd = Math.round(row.cost_usd * 1e10) / 1e10;
  return { ok: true, value: [...rows.values()] };
}

export type PrecisionRow = {
  category: string;
  /** Published Findings: open, fixed or dismissed. */
  findings: number;
  open: number;
  fixed: number;
  dismissed: number;
  /** `dismissed / findings`; a resolved thread is a weak signal, not a verdict. */
  dismissedShare: number;
};

/**
 * Published Findings of the Runs a selection matches in `[since, until)`, per
 * category, most Findings first. `by` is ignored.
 */
export async function findingPrecision(
  sql: Sql,
  query: UsageQuery,
): Promise<Result<PrecisionRow[]>> {
  const forge = await forgeOf(sql, query);
  if (!forge.ok) return forge;
  if (forge.value === undefined) return { ok: true, value: [] };
  const rows = await sql<Omit<PrecisionRow, "dismissedShare">[]>`
    select f.category,
           count(*)::int as findings,
           (count(*) filter (where f.state = 'open'))::int as open,
           (count(*) filter (where f.state = 'fixed'))::int as fixed,
           (count(*) filter (where f.state = 'dismissed'))::int as dismissed
    from finding f
    join run r on r.id = f.first_run_id
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    where ${usageWhere(sql, forge.value, query)}
      and f.state in ${sql(findingStates)}
    group by f.category
    order by count(*) desc, f.category`;
  return {
    ok: true,
    value: rows.map((row) => ({
      ...row,
      dismissedShare: row.dismissed / row.findings,
    })),
  };
}

function add(row: UsageRow, group: Group) {
  row[`runs_${group.kind}`] += group.runs;
  row[`runs_${group.state}`] += group.runs;
  const stop = runStopReasons.find((reason) => reason === group.stopReason);
  if (stop) row[`stop_${stop}`] += group.runs;
  row.tokens_input += Number(group.input);
  row.tokens_output += Number(group.output);
  row.tokens_cache_read += Number(group.cacheRead);
  row.tokens_cache_write += Number(group.cacheWrite);
  row.cost_usd += Number(group.cost ?? 0);
  row.cost_is_lower_bound ||= group.unpriced;
  row.findings_open += Number(group.open);
  row.findings_fixed += Number(group.fixed);
  row.findings_dismissed += Number(group.dismissed);
  row.commands += Number(group.commands);
  if (group.kind === "reply" && group.state === "completed")
    row.replies += group.runs;
}

const breakdown = /^(runs|stop)_/;

function table(rows: UsageRow[]) {
  // Kind, state and stop reason columns that are zero in every row say nothing.
  const columns = usageColumns.filter(
    (column) =>
      column !== "cost_is_lower_bound" &&
      (!breakdown.test(column) || rows.some((row) => row[column] !== 0)),
  );
  const cell = (row: UsageRow, column: (typeof columns)[number]) =>
    column === "cost_usd"
      ? `${row.cost_is_lower_bound ? "≥ " : "≈ "}${formatUsd(row.cost_usd)}`
      : String(row[column]);
  return aligned([
    ["key", ...columns],
    ...rows.map((row) => [row.key, ...columns.map((c) => cell(row, c))]),
  ]);
}

/** Lines of cells as a plain-text table, each column as wide as its widest cell. */
export function aligned(lines: string[][]) {
  const widths = lines[0]?.map((_, i) =>
    Math.max(...lines.map((line) => line[i]?.length ?? 0)),
  );
  return lines
    .map((line) =>
      line
        .map((value, i) => value.padEnd(widths?.[i] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

export const csvValue = (value: unknown) => {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export function formatUsage(rows: UsageRow[], format: UsageFormat) {
  if (format === "json") return JSON.stringify(rows, null, 2);
  if (format === "table") return table(rows);
  return [
    ["key", ...usageColumns].join(","),
    ...rows.map((row) =>
      [row.key, ...usageColumns.map((column) => row[column])]
        .map(csvValue)
        .join(","),
    ),
  ].join("\n");
}
