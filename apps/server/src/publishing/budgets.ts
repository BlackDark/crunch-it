import {
  type Budgets,
  type EngineStart,
  type EntryBudgets,
  findForge,
  type HostConfig,
  type Result,
  type SpendCaps,
} from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import type { GitlabDiff } from "../forge/gitlab.ts";
import type { RunKind } from "../scheduling/scheduler.ts";
import type { RunStopReason } from "../scheduling/stop-reasons.ts";

export type BudgetSkip = { stopReason: RunStopReason; notice: string };

const count = (n: number) => n.toLocaleString("en-US");
const usd = (n: number) => `$${n.toFixed(2)}`;

export type SpendHost = Pick<HostConfig, "budgets" | "forges">;
type GroupCaps = { group: string; caps: SpendCaps };

const spendKeys = [
  "dailyCostUsd",
  "dailyTokens",
  "monthlyCostUsd",
  "monthlyTokens",
] as const;

/** Only the spend caps that are set. */
function setCaps(caps: SpendCaps | undefined): SpendCaps {
  const set: SpendCaps = {};
  for (const key of spendKeys)
    if (caps?.[key] !== undefined) set[key] = caps[key];
  return set;
}

type Target = { path: string; externalId: number };

/**
 * The `budgets` of the allow-list entries that hold one Project: its
 * `projects` entry, and every `groups` entry and subgroup that contains it,
 * outermost first. A `projects` entry names the Project by id or by path, and
 * GitLab paths ignore case.
 */
function entryBudgets(host: SpendHost, baseUrl: string, target: Target) {
  const forge = findForge(host.forges, baseUrl);
  const path = target.path.toLowerCase();
  const entry = forge?.projects.find(
    (p) =>
      p.project.toLowerCase() === path ||
      p.project === String(target.externalId),
  );
  const below = (group: string) => path.startsWith(`${group.toLowerCase()}/`);
  const groups: { group: string; budgets: EntryBudgets }[] = [];
  for (const groupEntry of forge?.groups ?? []) {
    if (!below(groupEntry.group)) continue;
    const { subgroups, ...budgets } = groupEntry.budgets ?? {};
    groups.push({ group: groupEntry.group, budgets });
    for (const subgroup of subgroups ?? [])
      if (below(subgroup.group))
        groups.push({ group: subgroup.group, budgets: subgroup });
  }
  return {
    project: entry?.budgets,
    groups: groups.sort((a, b) => a.group.length - b.group.length),
  };
}

/**
 * The spend caps a Run of one Project must pass: the global per-Project caps,
 * replaced key by key by its `projects` entry, and the caps of every group
 * that contains it, outermost first.
 */
export function runSpendCaps(
  host: SpendHost,
  baseUrl: string,
  target: Target,
): { project: SpendCaps; groups: GroupCaps[] } {
  const { project, groups } = entryBudgets(host, baseUrl, target);
  return {
    project: { ...setCaps(host.budgets), ...setCaps(project) },
    groups: groups
      .map(({ group, budgets }) => ({ group, caps: setCaps(budgets) }))
      .filter(({ caps }) => Object.keys(caps).length > 0),
  };
}

const reviewMaxTurns = 50;

/**
 * The engine's caps for one Run. A reply Run takes each of its caps from the
 * Project's entry, else from the nearest group that sets it, else the global
 * value.
 */
export function engineCaps(
  host: SpendHost,
  kind: RunKind,
  baseUrl: string,
  target: Target,
): EngineStart["caps"] {
  const { maxTokens } = host.budgets;
  if (kind !== "reply") return { maxTurns: reviewMaxTurns, maxTokens };
  const { project, groups } = entryBudgets(host, baseUrl, target);
  const nearest = [project, ...groups.map(({ budgets }) => budgets).reverse()];
  const cap = (key: "replyMaxTokens" | "replyMaxTurns") =>
    nearest.find((budgets) => budgets?.[key] !== undefined)?.[key] ??
    host.budgets[key];
  return {
    maxTurns: cap("replyMaxTurns"),
    maxTokens: Math.min(cap("replyMaxTokens"), maxTokens),
  };
}

export type Spent = {
  dayCost: number;
  dayTokens: number;
  monthCost: number;
  monthTokens: number;
};

const tokens = (sql: Sql) =>
  sql`m.input_tokens + m.output_tokens + m.cached_tokens + m.cache_write_tokens`;

/**
 * Spend of the UTC day and month up to `now`, over the model calls `scope`
 * selects. Without a month, the month totals cover the day only.
 */
async function spent(
  sql: Sql,
  scope: ReturnType<Sql>,
  { day, month }: { day: Date; month: Date | undefined },
): Promise<Spent> {
  const [row] = await sql<Spent[]>`
    select
      coalesce(sum(m.cost) filter (where m.created_at >= ${day}), 0)::float8
        as "dayCost",
      coalesce(sum(${tokens(sql)})
        filter (where m.cost is null and m.created_at >= ${day}), 0)::float8
        as "dayTokens",
      coalesce(sum(m.cost), 0)::float8 as "monthCost",
      coalesce(sum(${tokens(sql)}) filter (where m.cost is null), 0)::float8
        as "monthTokens"
    from model_call m
    join run r on r.id = m.run_id
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    where m.created_at >= ${month ?? day} and ${scope}`;
  return row ?? { dayCost: 0, dayTokens: 0, monthCost: 0, monthTokens: 0 };
}

const limits = (cost: number | undefined, tokens: number | undefined) =>
  [
    cost === undefined ? undefined : usd(cost),
    tokens === undefined
      ? undefined
      : `${count(tokens)} tokens of unpriced models`,
  ]
    .filter((part) => part !== undefined)
    .join(" or ");

const reached = (
  spentCost: number,
  spentTokens: number,
  cost?: number,
  tokens?: number,
) =>
  (cost !== undefined && spentCost >= cost) ||
  (tokens !== undefined && spentTokens >= tokens);

/** The first daily or monthly cap of `caps` that `spending` reached. */
function overCap(
  who: string,
  caps: SpendCaps,
  spending: Spent,
  nextMonth: string,
  reasons: { daily: RunStopReason; monthly: RunStopReason },
): BudgetSkip | undefined {
  if (
    reached(
      spending.dayCost,
      spending.dayTokens,
      caps.dailyCostUsd,
      caps.dailyTokens,
    )
  )
    return {
      stopReason: reasons.daily,
      notice: `${who} reached its daily cap (${limits(caps.dailyCostUsd, caps.dailyTokens)}), so no Run starts until the next UTC day.`,
    };
  if (
    reached(
      spending.monthCost,
      spending.monthTokens,
      caps.monthlyCostUsd,
      caps.monthlyTokens,
    )
  )
    return {
      stopReason: reasons.monthly,
      notice: `${who} reached its monthly cap (${limits(caps.monthlyCostUsd, caps.monthlyTokens)}), so no Run starts until ${nextMonth} UTC.`,
    };
  return undefined;
}

/**
 * The spend caps of the Project and of its groups over the UTC day and month,
 * then the hourly caps per Change Request. Every Run kind counts, but only
 * Runs that entered `running` and were neither skipped nor cancelled count
 * towards the Run cap. Group caps are soft: Runs of other Projects in the
 * group may start at the same time.
 */
export async function spendingCap(
  sql: Sql,
  host: SpendHost,
  run: {
    id: number;
    changeRequestId: number;
    projectRowId: number;
    baseUrl: string;
    projectPath: string;
    projectExternalId: number;
  },
  now = new Date(),
): Promise<Result<BudgetSkip | undefined>> {
  const budgets = host.budgets;
  const caps = runSpendCaps(host, run.baseUrl, {
    path: run.projectPath,
    externalId: run.projectExternalId,
  });
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  // Without a monthly cap, sum only the day's calls.
  const window = (scoped: SpendCaps) => ({
    day,
    month:
      scoped.monthlyCostUsd !== undefined || scoped.monthlyTokens !== undefined
        ? month
        : undefined,
  });
  const nextMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  )
    .toISOString()
    .slice(0, 10);
  const projectSkip = overCap(
    "The Project",
    caps.project,
    await spent(
      sql,
      sql`cr.project_id = ${run.projectRowId}`,
      window(caps.project),
    ),
    nextMonth,
    { daily: "daily_cap", monthly: "monthly_cap" },
  );
  if (projectSkip) return { ok: true, value: projectSkip };
  for (const { group, caps: groupCaps } of caps.groups) {
    const groupSkip = overCap(
      `The group \`${group.replaceAll("`", "")}\``,
      groupCaps,
      await spent(
        sql,
        sql`p.forge_instance_id = (
            select forge_instance_id from project where id = ${run.projectRowId})
          and starts_with(lower(r.project_path), ${`${group.toLowerCase()}/`})`,
        window(groupCaps),
      ),
      nextMonth,
      { daily: "group_daily_cap", monthly: "group_monthly_cap" },
    );
    if (groupSkip) return { ok: true, value: groupSkip };
  }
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

export const forgeLimitNotice = (path: string, budgets: Budgets) =>
  `\`${path.replaceAll("`", "")}\` is over GitLab's diff size limit, and its diff in the checkout is binary or over the cap of ${count(budgets.maxBytes)} bytes, so this Review skips it.`;

/** `numeric(…, 10)` texts summed exactly, as a number. */
function costOf(costs: string[]): number {
  const scale = 10;
  const units = costs.reduce((sum, cost) => {
    const [whole = "0", fraction = ""] = cost.split(".");
    return sum + BigInt(whole + fraction.padEnd(scale, "0").slice(0, scale));
  }, 0n);
  const digits = units.toString().padStart(scale + 1, "0");
  return Number(`${digits.slice(0, -scale)}.${digits.slice(-scale)}`);
}

export type CapStatus = {
  scope: "project" | "group";
  /** The Project's or the group's path. */
  name: string;
  caps: SpendCaps;
  spent: Spent;
};

/**
 * What each Project and each group with caps spent this UTC day and month,
 * against the caps a Run of it must pass. Groups appear once, outermost first.
 * One query sums the month per Project path, over the given Projects and the
 * capped groups only; groups add up their Projects.
 */
export async function spendStatus(
  sql: Sql,
  host: SpendHost,
  forge: { id: number; baseUrl: string },
  projects: { id: number; path: string; externalId: number }[],
  now = new Date(),
): Promise<CapStatus[]> {
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const groups = new Map<string, GroupCaps>();
  const capped = projects.map((project) => {
    const caps = runSpendCaps(host, forge.baseUrl, project);
    for (const group of caps.groups)
      if (!groups.has(group.group.toLowerCase()))
        groups.set(group.group.toLowerCase(), group);
    return { project, caps: caps.project };
  });
  if (projects.length === 0) return [];
  const prefixes = [...groups.keys()].map(
    (group) => `${group.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`,
  );
  // Costs stay `numeric` text and add up as exact fixed-point units: float
  // sums of the per-path subtotals can land just under a cap that
  // spendingCap's single SQL sum reaches.
  const rows = await sql<
    {
      projectId: string;
      path: string;
      dayCost: string;
      dayTokens: number;
      monthCost: string;
      monthTokens: number;
    }[]
  >`
    select cr.project_id as "projectId", lower(r.project_path) as path,
      coalesce(sum(m.cost) filter (where m.created_at >= ${day}), 0)::numeric(30, 10)::text
        as "dayCost",
      coalesce(sum(${tokens(sql)})
        filter (where m.cost is null and m.created_at >= ${day}), 0)::float8
        as "dayTokens",
      coalesce(sum(m.cost), 0)::numeric(30, 10)::text as "monthCost",
      coalesce(sum(${tokens(sql)}) filter (where m.cost is null), 0)::float8
        as "monthTokens"
    from model_call m
    join run r on r.id = m.run_id
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    where m.created_at >= ${month} and p.forge_instance_id = ${forge.id}
      and (cr.project_id = any(${projects.map((p) => p.id)})
        or lower(r.project_path) like any(${prefixes}::text[]))
    group by cr.project_id, lower(r.project_path)`;
  const add = (selected: (typeof rows)[number][]): Spent => ({
    dayCost: costOf(selected.map((row) => row.dayCost)),
    dayTokens: selected.reduce((sum, row) => sum + row.dayTokens, 0),
    monthCost: costOf(selected.map((row) => row.monthCost)),
    monthTokens: selected.reduce((sum, row) => sum + row.monthTokens, 0),
  });
  const groupStatuses: CapStatus[] = [...groups.values()]
    .map(({ group, caps }) => ({
      scope: "group" as const,
      name: group,
      caps,
      spent: add(
        rows.filter((row) => row.path.startsWith(`${group.toLowerCase()}/`)),
      ),
    }))
    .sort((a, b) => a.name.length - b.name.length);
  const statuses: CapStatus[] = capped.map(({ project, caps }) => ({
    scope: "project",
    name: project.path,
    caps,
    spent: add(rows.filter((row) => Number(row.projectId) === project.id)),
  }));
  return [...groupStatuses, ...statuses];
}
