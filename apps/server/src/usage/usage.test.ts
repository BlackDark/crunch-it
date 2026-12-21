import type postgres from "postgres";
import { describe, expect, it } from "vitest";
import { runCli } from "../test-support/cli.ts";
import { type SeedRun, seedRuns as seed } from "../test-support/run-seed.ts";
import {
  findingPrecision,
  formatUsage,
  type UsageQuery,
  type UsageRow,
  usageReport,
} from "./usage.ts";
import { parseBound } from "./usage-command.ts";

const december = {
  since: new Date("2026-12-01T00:00:00Z"),
  until: new Date("2027-01-01T00:00:00Z"),
};

async function report(sql: postgres.Sql, query: Partial<UsageQuery>) {
  const result = await usageReport(sql, { ...december, ...query });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const byKey = (rows: UsageRow[]) =>
  Object.fromEntries(rows.map((row) => [row.key, row]));

const estate: SeedRun[] = [
  {
    path: "platform/backend/api",
    createdAt: "2026-12-01T00:00:00Z",
    calls: [{ input: 100, output: 10, cost: 0.5 }],
    findings: ["open", "fixed", "dismissed", "pending"],
    commands: 1,
  },
  {
    path: "platform/backend/api",
    kind: "full_review",
    state: "skipped",
    stopReason: "size_cap",
    createdAt: "2026-12-02T10:00:00Z",
  },
  {
    path: "platform/backend/worker",
    kind: "reply",
    createdAt: "2026-12-02T11:00:00Z",
    calls: [{ input: 50, output: 5, cost: null }],
  },
  {
    path: "platform/web",
    state: "failed",
    stopReason: "error",
    createdAt: "2026-12-03T00:00:00Z",
    calls: [{ input: 10, output: 1, cost: 0.25 }],
  },
  { path: "platform-ops/app", createdAt: "2026-12-04T00:00:00Z" },
  {
    path: "platform/backend/api",
    createdAt: "2026-11-30T23:59:59Z",
    calls: [{ input: 1000, output: 1000, cost: 9 }],
  },
  {
    path: "platform/backend/api",
    createdAt: "2027-01-01T00:00:00Z",
    calls: [{ input: 1000, output: 1000, cost: 9 }],
  },
  {
    path: "platform/backend/api",
    forge: "https://b.test",
    kind: "cleanup",
    createdAt: "2026-12-05T00:00:00Z",
  },
];

describe("usageReport", () => {
  it("totals a Project, a subgroup and the top group, keeping platform-ops out of platform", async () => {
    const { sql } = await seed(estate);

    const [api] = await report(sql, {
      forge: "https://a.test/",
      project: "platform/backend/api",
    });
    expect(api).toMatchObject({
      key: "total",
      runs_review: 1,
      runs_full_review: 1,
      runs_completed: 1,
      runs_skipped: 1,
      stop_size_cap: 1,
      tokens_input: 100,
      tokens_output: 10,
      tokens_cache_read: 3,
      tokens_cache_write: 4,
      cost_usd: 0.5,
      cost_is_lower_bound: false,
      findings_open: 1,
      findings_fixed: 1,
      findings_dismissed: 1,
      commands: 1,
      replies: 0,
    });

    const [backend] = await report(sql, {
      forge: "https://a.test",
      group: "platform/backend",
    });
    expect(backend).toMatchObject({
      runs_review: 1,
      runs_full_review: 1,
      runs_reply: 1,
      tokens_input: 150,
      cost_usd: 0.5,
      cost_is_lower_bound: true,
      replies: 1,
    });

    const [platform] = await report(sql, {
      forge: "https://a.test",
      group: "platform",
    });
    expect(platform).toMatchObject({
      runs_review: 2,
      runs_failed: 1,
      stop_error: 1,
      tokens_input: 160,
      cost_usd: 0.75,
      cost_is_lower_bound: true,
    });
  });

  it("counts Runs inside [since, until) only", async () => {
    const { sql } = await seed(estate);

    const [inside] = await report(sql, {
      forge: "https://a.test",
      project: "platform/backend/api",
    });
    const [all] = await report(sql, {
      forge: "https://a.test",
      project: "platform/backend/api",
      since: new Date("2026-11-30T23:59:59Z"),
      until: new Date("2027-01-01T00:00:01Z"),
    });

    expect(inside?.tokens_input).toBe(100);
    expect(all?.tokens_input).toBe(2100);
  });

  it("keeps the Runs of a Project that moved under its old path", async () => {
    const { sql } = await seed(estate);
    await sql`update project set path = 'platform-ops/api' where path = 'platform/backend/api'`;

    const [backend] = await report(sql, {
      forge: "https://a.test",
      group: "platform/backend",
    });
    const [ops] = await report(sql, {
      forge: "https://a.test",
      group: "platform-ops",
    });

    expect(backend?.runs_review).toBe(1);
    expect(ops?.runs_review).toBe(1);
  });

  it("splits by the next segment below --group, a Project directly in it counting under its own path", async () => {
    const { sql } = await seed(estate);

    const rows = await report(sql, {
      forge: "https://a.test",
      group: "platform",
      by: "group",
    });

    expect(rows.map((row) => row.key)).toEqual([
      "platform/backend",
      "platform/web",
    ]);
    const total = await report(sql, {
      forge: "https://a.test",
      group: "platform",
    });
    expect(rows.reduce((sum, row) => sum + row.tokens_input, 0)).toBe(
      total[0]?.tokens_input,
    );
  });

  it("splits by top-level group without --group, and by project and day", async () => {
    const { sql } = await seed(estate);

    const groups = byKey(
      await report(sql, { forge: "https://a.test", by: "group" }),
    );
    expect(Object.keys(groups)).toEqual(["platform", "platform-ops"]);
    expect(groups.platform?.runs_completed).toBe(2);

    const projects = await report(sql, {
      forge: "https://a.test",
      group: "platform/backend",
      by: "project",
    });
    expect(projects.map((row) => row.key)).toEqual([
      "platform/backend/api",
      "platform/backend/worker",
    ]);

    const days = await report(sql, {
      forge: "https://a.test",
      group: "platform",
      by: "day",
    });
    expect(
      days.map((row) => [
        row.key,
        row.runs_review + row.runs_full_review + row.runs_reply,
      ]),
    ).toEqual([
      ["2026-12-01", 1],
      ["2026-12-02", 2],
      ["2026-12-03", 1],
    ]);
  });

  it("counts Runs without a stop reason only by kind and state", async () => {
    const { sql } = await seed(estate);

    const [platformOps] = await report(sql, {
      forge: "https://a.test",
      group: "platform-ops",
    });

    expect(platformOps).toMatchObject({ runs_review: 1, runs_completed: 1 });
    const stops = Object.entries(platformOps ?? {}).filter(
      ([column, value]) => column.startsWith("stop_") && value !== 0,
    );
    expect(stops).toEqual([]);
  });

  it("leaves out silent skips only when asked, as the web app does", async () => {
    const { sql } = await seed([
      { path: "acme/app", createdAt: "2026-12-01T00:00:00Z" },
      {
        path: "acme/app",
        state: "skipped",
        stopReason: "ignored_author",
        createdAt: "2026-12-01T00:00:00Z",
      },
      {
        path: "acme/app",
        state: "skipped",
        stopReason: "daily_cap",
        createdAt: "2026-12-01T00:00:00Z",
      },
    ]);

    const [all] = await report(sql, { forge: "https://a.test" });
    const [shown] = await report(sql, {
      forge: "https://a.test",
      withoutSilentSkips: true,
    });

    expect(all).toMatchObject({ runs_review: 3, stop_ignored_author: 1 });
    expect(shown).toMatchObject({
      runs_review: 2,
      stop_ignored_author: 0,
      stop_daily_cap: 1,
    });
  });

  it("needs --forge only when the selection matches Runs on more than one Forge", async () => {
    const { sql } = await seed(estate);

    expect(
      await usageReport(sql, { ...december, project: "platform/backend/api" }),
    ).toEqual({
      ok: false,
      error: expect.stringMatching(
        /more than one Forge.*https:\/\/a\.test.*https:\/\/b\.test.*--forge/,
      ),
    });
    expect((await usageReport(sql, december)).ok).toBe(false);
    const [web] = await report(sql, { project: "platform/web" });
    expect(web?.runs_failed).toBe(1);
    const [onB] = await report(sql, {
      forge: "https://b.test",
      project: "platform/backend/api",
    });
    expect(onB?.runs_cleanup).toBe(1);
    expect(
      await usageReport(sql, { ...december, forge: "https://c.test" }),
    ).toEqual({ ok: false, error: expect.stringContaining("https://c.test") });
  });

  it("reports one zero total row when nothing matches", async () => {
    const { sql } = await seed(estate);

    const [total] = await report(sql, { project: "nobody/here" });

    expect(total).toMatchObject({
      key: "total",
      runs_review: 0,
      cost_usd: 0,
      cost_is_lower_bound: false,
    });
  });
});

describe("formatUsage", () => {
  it("writes csv with one fixed column per kind, state and stop reason, and json with the same objects", async () => {
    const { sql } = await seed(estate);
    const rows = await report(sql, {
      forge: "https://a.test",
      group: "platform",
      by: "group",
    });

    const [header, ...lines] = formatUsage(rows, "csv").trimEnd().split("\n");
    // Columns added later go last, so a released header stays a prefix.
    const released = [
      "key",
      "runs_review",
      "runs_full_review",
      "runs_reply",
      "runs_cleanup",
      "runs_queued",
      "runs_retry_wait",
      "runs_running",
      "runs_publishing",
      "runs_completed",
      "runs_skipped",
      "runs_cancelled",
      "runs_superseded",
      "runs_failed",
      "runs_budget_exceeded",
      "stop_draft",
      "stop_paused",
      "stop_fork",
      "stop_authorised_head_moved",
      "stop_ignored_author",
      "stop_ignored_label",
      "stop_low_role_author",
      "stop_size_cap",
      "stop_diff_too_large",
      "stop_daily_cap",
      "stop_monthly_cap",
      "stop_group_daily_cap",
      "stop_group_monthly_cap",
      "stop_hourly_cap",
      "stop_budget_exceeded",
      "stop_cancelled",
      "stop_error",
      "tokens_input",
      "tokens_output",
      "tokens_cache_read",
      "tokens_cache_write",
      "cost_usd",
      "cost_is_lower_bound",
      "findings_open",
      "findings_fixed",
      "findings_dismissed",
      "commands",
      "replies",
    ];
    expect(header?.split(",")).toEqual([
      ...released,
      "stop_head_not_in_merge_request",
      "stop_head_moved_before_drafts",
      "stop_head_moved_before_bulk_publish",
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^platform\/backend,1,1,1,0,/);
    expect(lines[0]).toMatch(/,0\.5,true,1,1,1,1,1,0,0,0$/);
    expect(JSON.parse(formatUsage(rows, "json"))).toEqual(rows);
  });

  it("prints a table with the cost as a lower bound when a call was unpriced", async () => {
    const { sql } = await seed(estate);
    const rows = await report(sql, { forge: "https://a.test", by: "group" });

    const table = formatUsage(rows, "table");

    expect(table).toMatch(/platform\s.*≥ \$0\.75/);
    expect(table).toMatch(/platform-ops\s.*≈ \$0\.00/);
    expect(table).not.toContain("stop_draft");
  });
});

describe("crunch-it usage", { timeout: 30_000 }, () => {
  it("prints the report from the database alone, and rejects a bad option", async () => {
    const { databaseUrl } = await seed(estate);
    const env = { DATABASE_URL: databaseUrl };

    const json = await runCli(
      [
        "usage",
        "--forge",
        "https://a.test",
        "--group",
        "platform",
        "--since",
        "2026-12-01",
        "--until",
        "2027-01-01",
        "--by",
        "project",
        "--format",
        "json",
      ],
      env,
    );
    expect(json).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(json.stdout).map((row: UsageRow) => row.key)).toEqual([
      "platform/backend/api",
      "platform/backend/worker",
      "platform/web",
    ]);

    for (const args of [
      ["--by", "week"],
      ["--group", "a", "--project", "a/b"],
      ["--since", "yesterday"],
      ["--since", "2026-12-01T00:00:00"],
      ["--since", "2027-01-01", "--until", "2026-12-01"],
      ["--format", "xml"],
    ]) {
      const refused = await runCli(["usage", ...args], env);
      expect(refused.code).toBe(1);
      expect(refused.stderr).not.toBe("");
    }
  });
});

describe("usage bounds", () => {
  it("reads a date as midnight UTC and a date-time only with Z or an offset", () => {
    expect(parseBound("since", "2026-12-01")).toEqual({
      ok: true,
      value: new Date("2026-12-01T00:00:00Z"),
    });
    expect(parseBound("since", "2026-12-01T05:00:00+05:00")).toEqual({
      ok: true,
      value: new Date("2026-12-01T00:00:00Z"),
    });
    expect(parseBound("until", "2026-12-01T00:00:00Z")).toMatchObject({
      ok: true,
    });
    expect(parseBound("since", "2026-12-01T00:00:00")).toEqual({
      ok: false,
      error:
        "--since: 2026-12-01T00:00:00 needs Z or an offset such as +01:00, or give a date",
    });
    for (const local of [
      "2026-12-01t00:00:00",
      "2026-12-01 00:00:00",
      "Dec 1 2026",
      "2026-12-01T00:00:00Zjunk",
    ])
      expect(parseBound("since", local)).toMatchObject({ ok: false });
    expect(parseBound("since", "2026-12-01 05:00:00+05:00")).toEqual({
      ok: true,
      value: new Date("2026-12-01T00:00:00Z"),
    });
    expect(parseBound("since", "2026-13-01")).toMatchObject({ ok: false });
  });
});

describe("findingPrecision", () => {
  const finding = (state: string, category: string) => ({ state, category });

  it("counts the Findings of each category and the share people dismissed", async () => {
    const { sql } = await seed([
      {
        path: "acme/app",
        createdAt: "2026-12-02T00:00:00Z",
        findings: [
          finding("open", "bug"),
          finding("fixed", "bug"),
          finding("dismissed", "bug"),
          finding("dismissed", "style"),
          finding("pending", "style"),
          finding("retired", "style"),
        ],
      },
      {
        path: "acme/web",
        createdAt: "2026-12-03T00:00:00Z",
        findings: [finding("dismissed", "bug"), finding("open", "security")],
      },
      {
        path: "acme/app",
        createdAt: "2026-11-30T00:00:00Z",
        findings: [finding("dismissed", "security")],
      },
    ]);

    const all = await findingPrecision(sql, {
      ...december,
      forge: "https://a.test",
    });
    expect(all).toEqual({
      ok: true,
      value: [
        {
          category: "bug",
          findings: 4,
          open: 1,
          fixed: 1,
          dismissed: 2,
          dismissedShare: 0.5,
        },
        {
          category: "security",
          findings: 1,
          open: 1,
          fixed: 0,
          dismissed: 0,
          dismissedShare: 0,
        },
        {
          category: "style",
          findings: 1,
          open: 0,
          fixed: 0,
          dismissed: 1,
          dismissedShare: 1,
        },
      ],
    });

    const [web] = await sql<
      { id: string }[]
    >`select id from project where path = 'acme/web'`;
    const one = await findingPrecision(sql, {
      ...december,
      forge: "https://a.test",
      projectIds: [Number(web?.id)],
    });
    expect(one.ok && one.value.map((row) => row.category)).toEqual([
      "bug",
      "security",
    ]);
  });
});
