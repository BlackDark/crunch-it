import type { Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { formatUsd } from "../publishing/status-render.ts";
import { type Purpose, purposeSql } from "./purpose.ts";
import {
  aligned,
  authorFilter,
  csvValue,
  forgeOf,
  pathFilter,
  type UsageFormat,
  type UsageQuery,
} from "./usage.ts";

/** How {@link modelUsage} groups model calls; the pair exists only in the web API. */
export const modelGroupings = ["model", "purpose"] as const;
export type ModelGrouping = (typeof modelGroupings)[number] | "model_purpose";

export type ModelUsageRow = {
  model?: string;
  purpose?: Purpose | "unknown";
  calls: number;
  /** Calls the fallback model answered; a count, never a grouping key. */
  fallbackCalls: number;
  /** Runs with a call in the row; one Run can count in several rows. */
  runs: number;
  tokens_input: number;
  tokens_output: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
  cost_usd: number;
  /** Some call had no price, so `cost_usd` is a lower bound. */
  cost_is_lower_bound: boolean;
};

type Group = {
  model?: string;
  purpose?: Purpose | "unknown";
  calls: number;
  fallbackCalls: number;
  runs: number;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  cost: string | null;
  unpriced: boolean;
};

/**
 * Model calls of the Runs a selection matches in `[since, until)`, grouped
 * by the stored model name, by Purpose or by both, most expensive first.
 * `query.by` is ignored; Runs are selected as in `usageReport`, so the costs
 * add up to its total.
 */
export async function modelUsage(
  sql: Sql,
  query: Omit<UsageQuery, "by">,
  by: ModelGrouping,
): Promise<Result<ModelUsageRow[]>> {
  const forge = await forgeOf(sql, query);
  if (!forge.ok) return forge;
  if (forge.value === undefined) return { ok: true, value: [] };
  return {
    ok: true,
    value: await modelCallGroups(
      sql,
      sql`p.forge_instance_id = ${forge.value}
        and r.created_at >= ${query.since} and r.created_at < ${query.until}
        and ${pathFilter(sql, query)}
        and ${query.projectIds === undefined ? sql`true` : sql`p.id = any(${query.projectIds})`}
        and ${authorFilter(sql, query)}`,
      by,
    ),
  };
}

/**
 * The model calls of the Runs a filter over `r` (run), `cr`
 * (change_request) and `p` (project) selects, grouped as in
 * {@link modelUsage}.
 */
export async function modelCallGroups(
  sql: Sql,
  where: ReturnType<Sql>,
  by: ModelGrouping,
): Promise<ModelUsageRow[]> {
  const purpose = purposeSql(sql, "mc", "r");
  const keys = {
    model: sql`mc.model as model`,
    purpose: sql`${purpose} as purpose`,
    model_purpose: sql`mc.model as model, ${purpose} as purpose`,
  }[by];
  const groupBy = { model: sql`1`, purpose: sql`1`, model_purpose: sql`1, 2` }[
    by
  ];
  const groups = await sql<Group[]>`
    select ${keys},
      count(*)::int as calls,
      (count(*) filter (where mc.fallback or mc.role = 'fallback'))::int as "fallbackCalls",
      count(distinct mc.run_id)::int as runs,
      sum(mc.input_tokens) as input, sum(mc.output_tokens) as output,
      sum(mc.cached_tokens) as "cacheRead",
      sum(mc.cache_write_tokens) as "cacheWrite",
      sum(mc.cost) as cost, bool_or(mc.cost is null) as unpriced
    from model_call mc
    join run r on r.id = mc.run_id
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    where ${where}
    group by ${groupBy}`;
  const rows = groups.map(
    ({ input, output, cacheRead, cacheWrite, cost, unpriced, ...key }) => ({
      ...key,
      tokens_input: Number(input),
      tokens_output: Number(output),
      tokens_cache_read: Number(cacheRead),
      tokens_cache_write: Number(cacheWrite),
      // numeric sums come back as text; rounding drops float noise digits.
      cost_usd: Math.round(Number(cost ?? 0) * 1e10) / 1e10,
      cost_is_lower_bound: unpriced,
    }),
  );
  return rows.sort(
    (a, b) =>
      b.cost_usd - a.cost_usd ||
      (a.model ?? "").localeCompare(b.model ?? "") ||
      (a.purpose ?? "").localeCompare(b.purpose ?? ""),
  );
}

const columns = [
  "calls",
  "fallbackCalls",
  "runs",
  "tokens_input",
  "tokens_output",
  "tokens_cache_read",
  "tokens_cache_write",
  "cost_usd",
  "cost_is_lower_bound",
] as const;
const csvNames: Record<(typeof columns)[number], string> = {
  calls: "calls",
  fallbackCalls: "calls_fallback",
  runs: "runs",
  tokens_input: "tokens_input",
  tokens_output: "tokens_output",
  tokens_cache_read: "tokens_cache_read",
  tokens_cache_write: "tokens_cache_write",
  cost_usd: "cost_usd",
  cost_is_lower_bound: "cost_is_lower_bound",
};

/** `crunch-it usage --by model|purpose`, with the key in the first column. */
export function formatModelUsage(
  rows: ModelUsageRow[],
  by: (typeof modelGroupings)[number],
  format: UsageFormat,
) {
  const keyed = rows.map(({ model, purpose, ...row }) => ({
    key: (by === "model" ? model : purpose) ?? "",
    ...row,
  }));
  if (format === "json") return JSON.stringify(keyed, null, 2);
  const header = ["key", ...columns.map((column) => csvNames[column])];
  if (format === "csv")
    return [
      header.join(","),
      ...keyed.map((row) =>
        [row.key, ...columns.map((column) => row[column])]
          .map(csvValue)
          .join(","),
      ),
    ].join("\n");
  const shown = columns.filter((column) => column !== "cost_is_lower_bound");
  return aligned([
    ["key", ...shown.map((column) => csvNames[column])],
    ...keyed.map((row) => [
      row.key,
      ...shown.map((column) =>
        column === "cost_usd"
          ? `${row.cost_is_lower_bound ? "≥ " : "≈ "}${formatUsd(row.cost_usd)}`
          : String(row[column]),
      ),
    ]),
  ]);
}
