import type { HostConfig } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { runKind } from "../db/schema.ts";
import { expirePending } from "../learnings/learning-store.ts";
import { spendStatus } from "../publishing/budgets.ts";
import { modelUsage } from "../usage/model-usage.ts";
import { type UsageRow, usageReport } from "../usage/usage.ts";
import type { Viewer, VisibleProject } from "./access.ts";
import { attentionRuns, latestReviews, queueSummary } from "./runs.ts";

export const dayMs = 24 * 60 * 60 * 1000;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const utcDay = (date: Date) =>
  new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );

const runsOf = (row: UsageRow) =>
  runKind.enumValues.reduce((sum, kind) => sum + row[`runs_${kind}`], 0);
const findingsOf = (row: UsageRow) =>
  row.findings_open + row.findings_fixed + row.findings_dismissed;
const tokensOf = (
  row: Pick<
    UsageRow,
    | "tokens_input"
    | "tokens_output"
    | "tokens_cache_read"
    | "tokens_cache_write"
  >,
) =>
  row.tokens_input +
  row.tokens_output +
  row.tokens_cache_read +
  row.tokens_cache_write;

async function pendingLearnings(sql: Sql, projects: VisibleProject[]) {
  if (projects.length === 0) return 0;
  await expirePending(sql);
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from learning
    where state = 'pending' and project_id = any(${projects.map((p) => p.id)})`;
  return row?.count ?? 0;
}

/**
 * The Overview of what a viewer sees: Runs that need attention, the whole
 * queue, the latest Reviews, cost per day over the last 30 UTC days, this
 * month per Project, the budget caps that apply and the pending Learnings.
 */
export async function overviewOf(
  deps: {
    sql: Sql;
    host: Pick<HostConfig, "forges" | "budgets">;
  },
  viewer: Viewer,
  projects: VisibleProject[],
  now: Date,
) {
  const { sql, host } = deps;
  const today = utcDay(now);
  const since = new Date(today.getTime() - 29 * dayMs);
  const until = new Date(today.getTime() + dayMs);
  const month = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
  );
  const scope = {
    forge: viewer.baseUrl,
    projectIds: projects.map((p) => p.id),
    withoutSilentSkips: true,
  };
  const [
    daily,
    monthByProject,
    monthByModel,
    caps,
    pending,
    queue,
    attention,
    latest,
  ] = await Promise.all([
    usageReport(sql, { ...scope, since, until, by: "day" }),
    usageReport(sql, { ...scope, since: month, until, by: "project" }),
    modelUsage(sql, { ...scope, since: month, until }, "model"),
    spendStatus(
      sql,
      host,
      { id: viewer.forgeInstanceId, baseUrl: viewer.baseUrl },
      projects,
      now,
    ),
    pendingLearnings(sql, projects),
    queueSummary(sql, now),
    attentionRuns(sql, projects, now),
    latestReviews(sql, projects),
  ]);
  if (!daily.ok) return daily;
  if (!monthByProject.ok) return monthByProject;
  if (!monthByModel.ok) return monthByModel;
  const pricedSpend = monthByModel.value.reduce(
    (sum, row) => sum + row.cost_usd,
    0,
  );
  const byDay = new Map(daily.value.map((row) => [row.key, row]));
  return {
    ok: true as const,
    value: {
      month: isoDay(month).slice(0, 7),
      queue,
      attention,
      latestReviews: latest,
      costByDay: Array.from({ length: 30 }, (_, i) => {
        const key = isoDay(new Date(since.getTime() + i * dayMs));
        const row = byDay.get(key);
        return {
          day: key,
          costUsd: row?.cost_usd ?? 0,
          runs: row ? runsOf(row) : 0,
        };
      }),
      monthByProject: monthByProject.value
        .map((row) => ({
          id: projects.find((p) => p.path === row.key)?.id ?? null,
          path: row.key,
          costUsd: row.cost_usd,
          costIsLowerBound: row.cost_is_lower_bound,
          runs: runsOf(row),
          findings: findingsOf(row),
          tokens: tokensOf(row),
        }))
        .sort((a, b) => b.costUsd - a.costUsd),
      monthByModel: monthByModel.value.map((row) => ({
        model: row.model ?? "",
        costUsd: row.cost_usd,
        costIsLowerBound: row.cost_is_lower_bound,
        /** Priced cost over all priced cost; null for a model without a price. */
        share:
          row.cost_usd === 0 && row.cost_is_lower_bound
            ? null
            : pricedSpend > 0
              ? row.cost_usd / pricedSpend
              : 0,
        tokens: tokensOf(row),
        fallbackCalls: row.fallbackCalls,
      })),
      caps: caps.filter((cap) => Object.keys(cap.caps).length > 0),
      pendingLearnings: pending,
      projects: projects.length,
    },
  };
}
