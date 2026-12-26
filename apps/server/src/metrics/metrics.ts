import { Hono } from "hono";
import type { Sql } from "../db/client.ts";
import { dueRuns } from "../scheduling/queue.ts";
import {
  activeRunStates,
  terminalRunStates,
} from "../scheduling/transitions.ts";
import { purposeSql } from "../usage/purpose.ts";
import { needsAttention } from "../web/attention.ts";

export type MetricsOptions = {
  /** Off on large instances: labels then stop at the top-level group. */
  projectLabels: boolean;
};

type Labels = Record<string, string>;
type Kind = "gauge" | "counter" | "histogram";

/** Categories the review prompt names; anything else the model writes is `other`. */
const findingCategories = [
  "security",
  "bug",
  "performance",
  "maintainability",
  "style",
] as const;

function findingCategory(category: string) {
  const normalised = category.trim().toLowerCase();
  return findingCategories.find((known) => known === normalised) ?? "other";
}

/** Upper bounds of the Run duration histogram, in seconds. */
const durationBuckets = [10, 30, 60, 120, 300, 600, 1200, 1800, 3600];

const nonTerminalStates: readonly string[] = activeRunStates;
const terminalStates: readonly string[] = terminalRunStates;

const escapeLabel = (value: string) =>
  value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");

const labelText = (labels: Labels) => {
  const pairs = Object.entries(labels).map(
    ([k, v]) => `${k}="${escapeLabel(v)}"`,
  );
  return pairs.length === 0 ? "" : `{${pairs.join(",")}}`;
};

/** Collects samples per metric and sums those that end up with equal labels. */
class Exposition {
  private readonly metrics = new Map<
    string,
    { kind: Kind; help: string; samples: Map<string, number> }
  >();

  private readonly options: MetricsOptions;

  constructor(options: MetricsOptions) {
    this.options = options;
  }

  define(name: string, kind: Kind, help: string) {
    this.metrics.set(name, { kind, help, samples: new Map() });
  }

  /** forge, top-level group and, when enabled, Project of a Project path. */
  where(forge: string, path: string): Labels {
    const group = path.split("/")[0] ?? path;
    return this.options.projectLabels
      ? { forge, group, project: path }
      : { forge, group };
  }

  add(name: string, labels: Labels, value: number, suffix = "") {
    const metric = this.metrics.get(name);
    if (!metric) throw new Error(`metric ${name} is not defined`);
    const key = `${name}${suffix}${labelText(labels)}`;
    metric.samples.set(key, (metric.samples.get(key) ?? 0) + value);
  }

  text() {
    const lines: string[] = [];
    for (const [name, metric] of this.metrics) {
      lines.push(
        `# HELP ${name} ${metric.help}`,
        `# TYPE ${name} ${metric.kind}`,
      );
      for (const [key, value] of metric.samples) lines.push(`${key} ${value}`);
    }
    return `${lines.join("\n")}\n`;
  }
}

type PathRow = { forge: string; path: string };

async function runGauges(sql: Sql, out: Exposition, now: Date) {
  out.define(
    "crunch_it_runs",
    "gauge",
    "Runs in a non-terminal state, by kind and state.",
  );
  const runs = await sql<
    (PathRow & { kind: string; state: string; count: number })[]
  >`
    select fi.base_url as forge, r.project_path as path, r.kind, r.state,
           count(*)::int as count
    from run r
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where r.state = any(${nonTerminalStates}::run_state[])
    group by 1, 2, 3, 4`;
  for (const row of runs)
    out.add(
      "crunch_it_runs",
      { kind: row.kind, state: row.state, ...out.where(row.forge, row.path) },
      row.count,
    );

  out.define(
    "crunch_it_queue_due_runs",
    "gauge",
    "Queued and retry_wait Runs whose start time has come.",
  );
  out.define(
    "crunch_it_queue_oldest_due_age_seconds",
    "gauge",
    "Seconds since the oldest due Run became due; 0 with none.",
  );
  const queue = await dueRuns(sql, now);
  out.add("crunch_it_queue_due_runs", {}, queue.due);
  out.add(
    "crunch_it_queue_oldest_due_age_seconds",
    {},
    queue.oldest
      ? Math.max(0, (now.getTime() - queue.oldest.getTime()) / 1000)
      : 0,
  );
}

async function findingGauge(sql: Sql, out: Exposition) {
  out.define(
    "crunch_it_findings",
    "gauge",
    "Findings by state, severity and category (unknown categories are other), on the Project's current path.",
  );
  const findings = await sql<
    (PathRow & {
      state: string;
      severity: string;
      category: string;
      count: number;
    })[]
  >`
    select fi.base_url as forge, p.path, f.state, f.severity, f.category,
           count(*)::int as count
    from finding f
    join change_request cr on cr.id = f.change_request_id
    join project p on p.id = cr.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where f.state in ('open', 'fixed', 'dismissed')
    group by 1, 2, 3, 4, 5`;
  for (const row of findings)
    out.add(
      "crunch_it_findings",
      {
        state: row.state,
        severity: row.severity,
        category: findingCategory(row.category),
        ...out.where(row.forge, row.path),
      },
      row.count,
    );
}

async function runCounters(sql: Sql, out: Exposition) {
  out.define(
    "crunch_it_runs_finished_total",
    "counter",
    "Runs in a terminal state, by kind, state and stop reason (none when unset).",
  );
  const finished = await sql<
    (PathRow & {
      kind: string;
      state: string;
      stopReason: string;
      count: number;
    })[]
  >`
    select fi.base_url as forge, r.project_path as path, r.kind, r.state,
           coalesce(r.stop_reason, 'none') as "stopReason", count(*)::int as count
    from run r
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where r.state = any(${terminalStates}::run_state[])
    group by 1, 2, 3, 4, 5`;
  for (const row of finished)
    out.add(
      "crunch_it_runs_finished_total",
      {
        kind: row.kind,
        state: row.state,
        stop_reason: row.stopReason,
        ...out.where(row.forge, row.path),
      },
      row.count,
    );

  out.define(
    "crunch_it_run_duration_seconds",
    "histogram",
    "Duration of finished Runs that started, from the start of their last attempt.",
  );
  const durations = await sql<
    (PathRow & {
      kind: string;
      bucket: number;
      count: number;
      seconds: number;
    })[]
  >`
    with finished as (
      select fi.base_url as forge, r.project_path as path, r.kind,
             extract(epoch from r.finished_at - r.started_at)::float8 as seconds
      from run r
      join change_request cr on cr.id = r.change_request_id
      join project p on p.id = cr.project_id
      join forge_instance fi on fi.id = p.forge_instance_id
      where r.state = any(${terminalStates}::run_state[])
        and r.started_at is not null and r.finished_at is not null
    )
    select forge, path, kind,
           (select count(*) from unnest(${durationBuckets}::float8[]) b
             where b < seconds)::int as bucket,
           count(*)::int as count, sum(seconds)::float8 as seconds
    from finished group by 1, 2, 3, 4`;
  for (const row of durations) {
    const labels = { kind: row.kind, ...out.where(row.forge, row.path) };
    durationBuckets.forEach((bound, index) => {
      out.add(
        "crunch_it_run_duration_seconds",
        { ...labels, le: String(bound) },
        row.bucket <= index ? row.count : 0,
        "_bucket",
      );
    });
    out.add(
      "crunch_it_run_duration_seconds",
      { ...labels, le: "+Inf" },
      row.count,
      "_bucket",
    );
    out.add("crunch_it_run_duration_seconds", labels, row.seconds, "_sum");
    out.add("crunch_it_run_duration_seconds", labels, row.count, "_count");
  }
}

const tokenTypes = [
  ["input", "input"],
  ["output", "output"],
  ["cacheRead", "cache_read"],
  ["cacheWrite", "cache_write"],
] as const;

async function modelCounters(sql: Sql, out: Exposition) {
  out.define(
    "crunch_it_model_tokens_total",
    "counter",
    "Model tokens by model and type; priced=false marks calls of models without a price.",
  );
  out.define(
    "crunch_it_model_cost_usd_total",
    "counter",
    'Model cost in USD over priced calls only; crunch_it_model_tokens_total{priced="false"} shows what it leaves out.',
  );
  out.define(
    "crunch_it_model_calls_total",
    "counter",
    "Model calls by model, Purpose and whether the fallback model answered.",
  );
  const calls = await sql<
    (PathRow & {
      model: string;
      priced: boolean;
      input: string;
      output: string;
      cacheRead: string;
      cacheWrite: string;
      cost: string | null;
    })[]
  >`
    select fi.base_url as forge, r.project_path as path, mc.model,
           mc.cost is not null as priced,
           sum(mc.input_tokens) as input, sum(mc.output_tokens) as output,
           sum(mc.cached_tokens) as "cacheRead",
           sum(mc.cache_write_tokens) as "cacheWrite", sum(mc.cost) as cost
    from model_call mc
    join run r on r.id = mc.run_id
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    group by 1, 2, 3, 4`;
  for (const row of calls) {
    const where = out.where(row.forge, row.path);
    for (const [column, type] of tokenTypes)
      out.add(
        "crunch_it_model_tokens_total",
        { model: row.model, type, priced: String(row.priced), ...where },
        Number(row[column]),
      );
    if (row.priced)
      out.add(
        "crunch_it_model_cost_usd_total",
        { model: row.model, ...where },
        Number(row.cost),
      );
  }
  const purpose = purposeSql(sql, "mc", "r");
  const byCall = await sql<
    (PathRow & {
      model: string;
      purpose: string;
      fallback: boolean;
      count: number;
    })[]
  >`
    select fi.base_url as forge, r.project_path as path, mc.model,
           ${purpose} as purpose,
           (mc.fallback or mc.role = 'fallback') as fallback,
           count(*)::int as count
    from model_call mc
    join run r on r.id = mc.run_id
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    group by 1, 2, 3, 4, 5`;
  for (const row of byCall)
    out.add(
      "crunch_it_model_calls_total",
      {
        model: row.model,
        purpose: row.purpose,
        fallback: String(row.fallback),
        ...out.where(row.forge, row.path),
      },
      row.count,
    );
}

async function attentionGauge(sql: Sql, out: Exposition) {
  out.define(
    "crunch_it_runs_unacknowledged_attention",
    "gauge",
    "Unacknowledged Runs needing attention (failed, budget exceeded, or refused by a cap).",
  );
  const rows = await sql<(PathRow & { count: number })[]>`
    select fi.base_url as forge, r.project_path as path, count(*)::int as count
    from run r
    join change_request cr on cr.id = r.change_request_id
    join project p on p.id = cr.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where r.acknowledged_at is null and ${needsAttention(sql)}
    group by 1, 2`;
  for (const row of rows)
    out.add(
      "crunch_it_runs_unacknowledged_attention",
      out.where(row.forge, row.path),
      row.count,
    );
}

async function eventCounter(sql: Sql, out: Exposition) {
  out.define(
    "crunch_it_webhook_events_total",
    "counter",
    "Processed webhook events by kind and outcome.",
  );
  const events = await sql<
    { forge: string; kind: string; outcome: string; count: number }[]
  >`
    select fi.base_url as forge, e.kind, e.outcome, count(*)::int as count
    from event e
    join project p on p.id = e.project_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where e.processed_at is not null and e.outcome is not null
    group by 1, 2, 3`;
  for (const row of events)
    out.add(
      "crunch_it_webhook_events_total",
      { forge: row.forge, kind: row.kind, outcome: row.outcome },
      row.count,
    );
}

/**
 * Cluster-wide metrics in the Prometheus text format, read from Postgres, so
 * a restart resets nothing and every replica reports the same numbers.
 */
export async function collectMetrics(
  sql: Sql,
  options: MetricsOptions & { now: Date },
) {
  const out = new Exposition(options);
  await runGauges(sql, out, options.now);
  await attentionGauge(sql, out);
  await findingGauge(sql, out);
  await runCounters(sql, out);
  await modelCounters(sql, out);
  await eventCounter(sql, out);
  return out.text();
}

/**
 * Runs `collect` at most once per `ttlMs` after it last finished: callers in
 * that time, and those arriving while it runs, share its result. A failure is
 * not kept.
 */
export function cachedCollector<T>(
  collect: () => Promise<T>,
  ttlMs: number,
  now: () => number = Date.now,
) {
  let cached: { value: Promise<T>; doneAt?: number } | undefined;
  return () => {
    if (
      cached &&
      (cached.doneAt === undefined || now() - cached.doneAt < ttlMs)
    )
      return cached.value;
    const entry: { value: Promise<T>; doneAt?: number } = { value: collect() };
    cached = entry;
    entry.value.then(
      () => {
        entry.doneAt = now();
      },
      () => {
        if (cached === entry) cached = undefined;
      },
    );
    return entry.value;
  };
}

export const scrapeIntervalMs = 15_000;

export function metricsApp(sql: Sql, options: MetricsOptions) {
  const collect = cachedCollector(
    () => collectMetrics(sql, { ...options, now: new Date() }),
    scrapeIntervalMs,
  );
  return new Hono().get("/metrics", async (c) => {
    const text = await collect();
    return c.text(text, 200, {
      "content-type": "text/plain; version=0.0.4; charset=utf-8",
    });
  });
}
