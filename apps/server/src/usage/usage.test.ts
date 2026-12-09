import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../test-support/cli.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import {
  formatUsage,
  type UsageQuery,
  type UsageRow,
  usageReport,
} from "./usage.ts";
import { parseBound } from "./usage-command.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

type SeedRun = {
  path: string;
  forge?: string;
  kind?: string;
  state?: string;
  stopReason?: string | null;
  createdAt: string;
  calls?: { input: number; output: number; cost: number | null }[];
  findings?: string[];
  commands?: number;
};

/** Two Forges; every Run gets its own Change Request on the project row of its path. */
async function seed(runs: SeedRun[]) {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  cleanups.push(() => sql.end());
  const forges = new Map<string, number>();
  const projects = new Map<string, number>();
  let iid = 0;
  for (const run of runs) {
    const baseUrl = run.forge ?? "https://a.test";
    if (!forges.has(baseUrl)) {
      const [forge] = await sql<{ id: string }[]>`
        insert into forge_instance (kind, base_url) values ('gitlab', ${baseUrl})
        returning id`;
      await sql`
        insert into forge_credential (forge_instance_id, name, secret_ref)
        values (${forge?.id ?? 0}, 'bot', 'BOT_TOKEN')`;
      forges.set(baseUrl, Number(forge?.id));
    }
    const forgeId = forges.get(baseUrl) ?? 0;
    const projectKey = `${baseUrl} ${run.path}`;
    if (!projects.has(projectKey)) {
      const [project] = await sql<{ id: string }[]>`
        insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
        values (${forgeId},
          (select id from forge_credential where forge_instance_id = ${forgeId}),
          ${projects.size + 1}, ${run.path}, false)
        returning id`;
      projects.set(projectKey, Number(project?.id));
    }
    iid += 1;
    const [changeRequest] = await sql<{ id: string }[]>`
      insert into change_request (project_id, iid)
      values (${projects.get(projectKey) ?? 0}, ${iid}) returning id`;
    const [row] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, stop_reason,
        not_before, max_wait_at, created_at)
      values (${changeRequest?.id ?? 0}, ${run.path}, ${run.kind ?? "review"},
        ${run.state ?? "completed"}, ${run.stopReason ?? null}, now(), now(),
        ${run.createdAt})
      returning id`;
    const runId = Number(row?.id);
    for (const call of run.calls ?? [])
      await sql`
        insert into model_call (run_id, role, model, input_tokens, output_tokens,
          cached_tokens, cache_write_tokens, cost)
        values (${runId}, 'review', 'm', ${call.input}, ${call.output}, 3, 4, ${call.cost})`;
    for (const state of run.findings ?? [])
      await sql`
        insert into finding (change_request_id, first_run_id, severity, category,
          message, path, start_line, end_line, side, state)
        values (${changeRequest?.id ?? 0}, ${runId}, 'high', 'bug', 'm', 'a.ts',
          1, 1, 'new', ${state})`;
    for (let i = 0; i < (run.commands ?? 0); i++) {
      const [event] = await sql<{ id: string }[]>`
        insert into event (project_id, change_request_id, kind, payload, delivery_id)
        values (${projects.get(projectKey) ?? 0}, ${changeRequest?.id ?? 0},
          'note', '{}', ${`d-${runId}-${i}`})
        returning id`;
      await sql`
        insert into run_trigger (run_id, event_id, discussion_id, note_id, kind)
        values (${runId}, ${event?.id ?? 0}, 'd', ${i + 1}, 'command')`;
    }
  }
  return { sql, databaseUrl };
}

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
    expect(header?.split(",")).toEqual([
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
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^platform\/backend,1,1,1,0,/);
    expect(lines[0]).toMatch(/,0\.5,true,1,1,1,1,1$/);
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
