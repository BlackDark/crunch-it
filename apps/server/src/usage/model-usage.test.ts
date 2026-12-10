import type postgres from "postgres";
import { describe, expect, it } from "vitest";
import { runCli } from "../test-support/cli.ts";
import { type SeedRun, seedRuns as seed } from "../test-support/run-seed.ts";
import {
  formatModelUsage,
  type ModelGrouping,
  type ModelUsageRow,
  modelUsage,
} from "./model-usage.ts";
import { type UsageQuery, usageReport } from "./usage.ts";

const december = {
  forge: "https://a.test",
  since: new Date("2026-12-01T00:00:00Z"),
  until: new Date("2027-01-01T00:00:00Z"),
};

async function grouped(
  sql: postgres.Sql,
  by: ModelGrouping,
  query: Partial<UsageQuery> = {},
) {
  const result = await modelUsage(sql, { ...december, ...query }, by);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const call = (
  model: string,
  role: string,
  cost: number | null,
  extra: { fallback?: boolean } = {},
) => ({ model, role, input: 100, output: 10, cost, ...extra });

const estate: SeedRun[] = [
  {
    path: "g/api",
    createdAt: "2026-12-01T00:00:00Z",
    calls: [
      call("sonnet", "review", 0.5),
      call("sonnet", "review", 0.25),
      call("haiku", "summary", 0.05),
    ],
  },
  {
    path: "g/api",
    kind: "reply",
    createdAt: "2026-12-02T00:00:00Z",
    calls: [call("haiku", "summary", 0.02)],
  },
  {
    path: "g/web",
    createdAt: "2026-12-03T00:00:00Z",
    calls: [
      call("local", "review", null, { fallback: true }),
      call("local", "summary", null, { fallback: true }),
    ],
  },
  {
    path: "g/web",
    createdAt: "2026-12-04T00:00:00Z",
    calls: [call("haiku", "fallback", 0.03)],
  },
  {
    path: "g/api",
    createdAt: "2026-11-30T23:59:59Z",
    calls: [call("sonnet", "review", 9)],
  },
  {
    path: "g/api",
    createdAt: "2027-01-01T00:00:00Z",
    calls: [call("sonnet", "review", 9)],
  },
];

const pick = (rows: ModelUsageRow[]) =>
  rows.map(
    ({
      model,
      purpose,
      calls,
      fallbackCalls,
      runs,
      cost_usd,
      cost_is_lower_bound,
    }) => ({
      ...(model === undefined ? {} : { model }),
      ...(purpose === undefined ? {} : { purpose }),
      calls,
      fallbackCalls,
      runs,
      cost_usd,
      cost_is_lower_bound,
    }),
  );

describe("modelUsage", () => {
  it("groups by model, with two models in one Run, an unpriced model and fallback calls, inside [since, until) only", async () => {
    const { sql } = await seed(estate);

    expect(pick(await grouped(sql, "model"))).toEqual([
      {
        model: "sonnet",
        calls: 2,
        fallbackCalls: 0,
        runs: 1,
        cost_usd: 0.75,
        cost_is_lower_bound: false,
      },
      {
        model: "haiku",
        calls: 3,
        fallbackCalls: 1,
        runs: 3,
        cost_usd: 0.1,
        cost_is_lower_bound: false,
      },
      {
        model: "local",
        calls: 2,
        fallbackCalls: 2,
        runs: 1,
        cost_usd: 0,
        cost_is_lower_bound: true,
      },
    ]);
  });

  it("groups by Purpose, with old calls whose Purpose is unknown", async () => {
    const { sql } = await seed(estate);

    expect(pick(await grouped(sql, "purpose"))).toEqual([
      {
        purpose: "review",
        calls: 3,
        fallbackCalls: 1,
        runs: 2,
        cost_usd: 0.75,
        cost_is_lower_bound: true,
      },
      {
        purpose: "walkthrough",
        calls: 2,
        fallbackCalls: 1,
        runs: 2,
        cost_usd: 0.05,
        cost_is_lower_bound: true,
      },
      {
        purpose: "unknown",
        calls: 1,
        fallbackCalls: 1,
        runs: 1,
        cost_usd: 0.03,
        cost_is_lower_bound: false,
      },
      {
        purpose: "reply",
        calls: 1,
        fallbackCalls: 0,
        runs: 1,
        cost_usd: 0.02,
        cost_is_lower_bound: false,
      },
    ]);
  });

  it("groups by model and Purpose, and every grouping sums to the usageReport total", async () => {
    const { sql } = await seed(estate);
    const total = await usageReport(sql, december);
    if (!total.ok) throw new Error(total.error);
    const totalCost = total.value[0]?.cost_usd;

    const pairs = await grouped(sql, "model_purpose");
    expect(pairs.map((row) => `${row.model}/${row.purpose}`)).toEqual([
      "sonnet/review",
      "haiku/walkthrough",
      "haiku/unknown",
      "haiku/reply",
      "local/review",
      "local/walkthrough",
    ]);
    for (const by of ["model", "purpose", "model_purpose"] as const) {
      const rows = await grouped(sql, by);
      const sum = rows.reduce((s, row) => s + row.cost_usd, 0);
      expect(Math.round(sum * 1e10) / 1e10).toBe(totalCost);
      expect(rows.reduce((s, row) => s + row.tokens_input, 0)).toBe(
        total.value[0]?.tokens_input,
      );
    }
  });

  it("counts only the Projects asked for", async () => {
    const { sql } = await seed(estate);

    expect(pick(await grouped(sql, "model", { project: "g/web" }))).toEqual([
      {
        model: "haiku",
        calls: 1,
        fallbackCalls: 1,
        runs: 1,
        cost_usd: 0.03,
        cost_is_lower_bound: false,
      },
      {
        model: "local",
        calls: 2,
        fallbackCalls: 2,
        runs: 1,
        cost_usd: 0,
        cost_is_lower_bound: true,
      },
    ]);
  });

  it("formats a table, CSV and JSON keyed by the grouping", async () => {
    const { sql } = await seed(estate);
    const rows = await grouped(sql, "model");

    const table = formatModelUsage(rows, "model", "table").split("\n");
    expect(table[0]).toMatch(
      /^key\s+calls\s+calls_fallback\s+runs\s+tokens_input/,
    );
    expect(table[3]).toMatch(/^local\s.*≥ \$0\.00$/);
    expect(formatModelUsage(rows, "model", "csv").split("\n")).toEqual([
      "key,calls,calls_fallback,runs,tokens_input,tokens_output,tokens_cache_read,tokens_cache_write,cost_usd,cost_is_lower_bound",
      "sonnet,2,0,1,200,20,6,8,0.75,false",
      "haiku,3,1,3,300,30,9,12,0.1,false",
      "local,2,2,1,200,20,6,8,0,true",
    ]);
    expect(
      JSON.parse(formatModelUsage(rows, "model", "json"))[0],
    ).toMatchObject({
      key: "sonnet",
      calls: 2,
    });
  });
});

describe("crunch-it usage --by model|purpose", { timeout: 30_000 }, () => {
  it("prints the model report in every format", async () => {
    const { databaseUrl } = await seed(estate);
    const env = { DATABASE_URL: databaseUrl };
    const args = ["usage", "--since", "2026-12-01", "--until", "2027-01-01"];

    const csv = await runCli(
      [...args, "--by", "purpose", "--format", "csv"],
      env,
    );
    expect(csv).toMatchObject({ code: 0, stderr: "" });
    expect(
      csv.stdout
        .trim()
        .split("\n")
        .map((line) => line.split(",")[0]),
    ).toEqual(["key", "review", "walkthrough", "unknown", "reply"]);
    const table = await runCli([...args, "--by", "model"], env);
    expect(table.stdout).toMatch(/^key\s+calls\s+calls_fallback/);
  });
});
