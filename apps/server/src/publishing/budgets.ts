import type { Budgets, Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import type { GitlabDiff } from "../forge/gitlab.ts";
import type { RunStopReason } from "../scheduling/stop-reasons.ts";

export type BudgetSkip = { stopReason: RunStopReason; notice: string };

const count = (n: number) => n.toLocaleString("en-US");
const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * The daily cap per Project on the UTC day and the hourly caps per Change
 * Request. Every Run kind counts, but only Runs that entered `running` and
 * were neither skipped nor cancelled count towards the Run cap.
 */
export async function spendingCap(
  sql: Sql,
  budgets: Budgets,
  run: { id: number; changeRequestId: number; projectRowId: number },
): Promise<Result<BudgetSkip | undefined>> {
  const [day] = await sql<{ cost: number; unpricedTokens: number }[]>`
    select coalesce(sum(m.cost), 0)::float8 as cost,
      coalesce(sum(m.input_tokens + m.output_tokens + m.cached_tokens
        + m.cache_write_tokens) filter (where m.cost is null), 0)::float8
        as "unpricedTokens"
    from model_call m
    join run r on r.id = m.run_id
    join change_request cr on cr.id = r.change_request_id
    where cr.project_id = ${run.projectRowId}
      and m.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`;
  if (
    (day?.cost ?? 0) >= budgets.dailyCostUsd ||
    (day?.unpricedTokens ?? 0) >= budgets.dailyTokens
  )
    return {
      ok: true,
      value: {
        stopReason: "daily_cap",
        notice: `The Project reached its daily cap (${usd(budgets.dailyCostUsd)} or ${count(budgets.dailyTokens)} tokens of unpriced models), so no Run starts until the next UTC day.`,
      },
    };
  const [hour] = await sql<{ runs: number; cost: number }[]>`
    select
      (select count(*) from run
        where change_request_id = ${run.changeRequestId} and id <> ${run.id}
          and kind <> 'cleanup' and started_at > now() - interval '1 hour'
          and state not in ('queued', 'skipped', 'cancelled'))::int as runs,
      (select coalesce(sum(m.cost), 0) from model_call m
        join run r on r.id = m.run_id
        where r.change_request_id = ${run.changeRequestId}
          and m.created_at > now() - interval '1 hour')::float8 as cost`;
  if ((hour?.runs ?? 0) >= budgets.hourlyRuns)
    return {
      ok: true,
      value: {
        stopReason: "hourly_cap",
        notice: `This Change Request reached its cap of ${count(budgets.hourlyRuns)} Runs per hour, so no Run starts for the rest of the hour.`,
      },
    };
  if ((hour?.cost ?? 0) >= budgets.hourlyCostUsd)
    return {
      ok: true,
      value: {
        stopReason: "hourly_cap",
        notice: `This Change Request reached its cost cap of ${usd(budgets.hourlyCostUsd)} per hour, so no Run starts for the rest of the hour.`,
      },
    };
  return { ok: true, value: undefined };
}

export const diffCeilingNotice = (budgets: Budgets): BudgetSkip => ({
  stopReason: "diff_too_large",
  notice: `The raw diff is over the hard ceiling of ${count(budgets.rawDiffMaxBytes)} bytes, so it is not reviewed, not even by a \`full review\` command.`,
});

const changedLines = (patch: string) =>
  patch.split("\n").filter((line) => /^[+-]/.test(line)).length;

/** The per-Run size caps over the diff the agent reads, after ignore globs. */
export function sizeCap(
  budgets: Budgets,
  patches: string[],
): BudgetSkip | undefined {
  const sizes = [
    { what: "changed files", size: patches.length, cap: budgets.maxFiles },
    {
      what: "changed lines",
      size: patches.reduce((sum, patch) => sum + changedLines(patch), 0),
      cap: budgets.maxLines,
    },
    {
      what: "bytes of diff",
      size: patches.reduce((sum, patch) => sum + Buffer.byteLength(patch), 0),
      cap: budgets.maxBytes,
    },
  ];
  const over = sizes.find(({ size, cap }) => size > cap);
  if (!over) return undefined;
  return {
    stopReason: "size_cap",
    notice: `The change has ${count(over.size)} ${over.what}, over the cap of ${count(over.cap)}, so it is not reviewed. A \`full review\` command reviews it anyway.`,
  };
}

/** GitLab leaves the diff of a file over its own size limits empty. */
export const isOverForgeLimit = (diff: GitlabDiff) =>
  diff.collapsed === true || diff.too_large === true;

export const forgeLimitNotice = (path: string) =>
  `\`${path.replaceAll("`", "")}\` is over GitLab's diff size limit, so this Review skips it.`;
