import type { HostConfig } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { runKind } from "../db/schema.ts";
import { expirePending } from "../learnings/learning-store.ts";
import { spendStatus } from "../publishing/budgets.ts";
import { type UsageRow, usageReport } from "../usage/usage.ts";
import type { Viewer, VisibleProject } from "./access.ts";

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
const tokensOf = (row: UsageRow) =>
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
 * The Overview of what a viewer sees: cost per day over the last 30 UTC days,
 * this month per Project, the budget caps that apply and the pending
 * Learnings.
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
  };
  const [daily, monthByProject, caps, pending] = await Promise.all([
    usageReport(sql, { ...scope, since, until, by: "day" }),
    usageReport(sql, { ...scope, since: month, until, by: "project" }),
    spendStatus(
      sql,
      host,
      { id: viewer.forgeInstanceId, baseUrl: viewer.baseUrl },
      projects,
      now,
    ),
    pendingLearnings(sql, projects),
  ]);
  if (!daily.ok) return daily;
  if (!monthByProject.ok) return monthByProject;
  const byDay = new Map(daily.value.map((row) => [row.key, row]));
  return {
    ok: true as const,
    value: {
      month: isoDay(month).slice(0, 7),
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
          path: row.key,
          costUsd: row.cost_usd,
          costIsLowerBound: row.cost_is_lower_bound,
          runs: runsOf(row),
          findings: findingsOf(row),
          tokens: tokensOf(row),
        }))
        .sort((a, b) => b.costUsd - a.costUsd),
      caps: caps.filter((cap) => Object.keys(cap.caps).length > 0),
      pendingLearnings: pending,
      projects: projects.length,
    },
  };
}
