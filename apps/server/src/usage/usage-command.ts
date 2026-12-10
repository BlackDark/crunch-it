import { parseArgs } from "node:util";
import { type Result, trimSlashes } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { formatModelUsage, modelGroupings, modelUsage } from "./model-usage.ts";
import {
  formatUsage,
  type UsageFormat,
  usageFormats,
  usageGroupings,
  usageReport,
} from "./usage.ts";

const usage =
  "usage: crunch-it usage [--forge <baseUrl>] [--group <path> | --project <path>] [--since <date>] [--until <date>] [--by project|group|day|model|purpose] [--format table|csv|json]";

const fail = (error: string) => ({ ok: false as const, error });

const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const zonedDateTime =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * A date is midnight UTC. A date-time needs `Z` or an offset: without one,
 * `Date` reads it in the host's time zone, so any other form is refused.
 */
export function parseBound(name: string, value: string): Result<Date> {
  if (!dateOnly.test(value) && !zonedDateTime.test(value))
    return fail(
      `--${name}: ${value} needs Z or an offset such as +01:00, or give a date`,
    );
  const parsed = new Date(value.replace(" ", "T"));
  return Number.isNaN(parsed.getTime())
    ? fail(`--${name}: invalid date ${value}`)
    : { ok: true, value: parsed };
}

function date(name: string, value: string | undefined, fallback: Date) {
  if (value === undefined) return { ok: true as const, value: fallback };
  return parseBound(name, value);
}

function oneOf<T extends string>(
  name: string,
  allowed: readonly T[],
  value: string | undefined,
): Result<T | undefined> {
  if (value === undefined || allowed.includes(value as T))
    return { ok: true, value: value as T | undefined };
  return fail(`--${name} must be one of ${allowed.join(", ")}`);
}

/** `crunch-it usage`: read-only cost and usage per Project and group. */
export async function runUsageCommand(
  deps: { sql: Sql; now?: Date },
  args: string[],
): Promise<Result<string>> {
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({
      args,
      strict: true,
      options: Object.fromEntries(
        ["forge", "group", "project", "since", "until", "by", "format"].map(
          (name) => [name, { type: "string" as const }],
        ),
      ),
    }));
  } catch (error) {
    return fail(`${(error as Error).message}\n${usage}`);
  }
  if (values.group !== undefined && values.project !== undefined)
    return fail(`--group and --project exclude each other\n${usage}`);
  const now = deps.now ?? new Date();
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const since = date("since", values.since, monthStart);
  if (!since.ok) return since;
  const until = date("until", values.until, now);
  if (!until.ok) return until;
  if (since.value >= until.value) return fail("--since must be before --until");
  const by = oneOf("by", [...usageGroupings, ...modelGroupings], values.by);
  if (!by.ok) return by;
  const format = oneOf<UsageFormat>("format", usageFormats, values.format);
  if (!format.ok) return format;
  const query = {
    forge: values.forge,
    group: values.group === undefined ? undefined : trimSlashes(values.group),
    project: values.project,
    since: since.value,
    until: until.value,
  };
  if (by.value === "model" || by.value === "purpose") {
    const rows = await modelUsage(deps.sql, query, by.value);
    if (!rows.ok) return rows;
    return {
      ok: true,
      value: formatModelUsage(rows.value, by.value, format.value ?? "table"),
    };
  }
  const rows = await usageReport(deps.sql, { ...query, by: by.value });
  if (!rows.ok) return rows;
  return { ok: true, value: formatUsage(rows.value, format.value ?? "table") };
}
