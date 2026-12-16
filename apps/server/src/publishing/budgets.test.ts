import { type Budgets, defaultBudgets, type HostConfig } from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import { type SeedRun, seedRuns } from "../test-support/run-seed.ts";
import { runSpendCaps, type SpendHost, spendingCap } from "./budgets.ts";

type Forge = HostConfig["forges"][number];

const forge = (entries: Partial<Forge> = {}): Forge => ({
  kind: "gitlab",
  baseUrl: "https://a.test/",
  credentials: { bot: { tokenEnv: "BOT_TOKEN" } },
  groups: [],
  projects: [],
  ...entries,
});

const group = (
  path: string,
  budgets: Forge["groups"][number]["budgets"],
): Forge["groups"][number] => ({
  group: path,
  credential: "bot",
  registerWebhook: false,
  includeSubgroups: true,
  includeShared: true,
  budgets,
});

const host = (budgets: Partial<Budgets>, ...forges: Forge[]): SpendHost => ({
  budgets: { ...defaultBudgets, ...budgets },
  forges,
});

const now = new Date("2026-12-15T12:00:00Z");
const today = "2026-12-15T09:00:00Z";
const priced = (cost: number, at = today) => ({
  input: 10,
  output: 10,
  cost,
  at,
});

/** The cap decision for a new Run of `target`, after `runs`. */
async function decide(
  runs: SeedRun[],
  target: { path: string; forge?: string },
  spendHost: SpendHost,
  at = now,
) {
  const { sql } = await seedRuns([...runs, { ...target, state: "queued" }]);
  const [run] = await sql<
    { id: string; changeRequestId: string; projectRowId: string }[]
  >`
    select r.id, r.change_request_id as "changeRequestId",
      cr.project_id as "projectRowId"
    from run r join change_request cr on cr.id = r.change_request_id
    order by r.id desc limit 1`;
  const result = await spendingCap(
    sql,
    spendHost,
    {
      id: Number(run?.id),
      changeRequestId: Number(run?.changeRequestId),
      projectRowId: Number(run?.projectRowId),
      baseUrl: target.forge ?? "https://a.test",
      projectPath: target.path,
      projectExternalId: Number(run?.projectRowId) + 1000,
    },
    at,
  );
  if (!result.ok) throw new Error(result.error);
  return { decision: result.value, sql, runId: Number(run?.id) };
}

describe("runSpendCaps", () => {
  it("replaces the global Project caps key by key with a projects entry, and lists every containing group and subgroup, outermost first", () => {
    const config = host(
      { dailyCostUsd: 5, monthlyTokens: 100 },
      forge({
        projects: [
          {
            project: "platform/backend/api",
            credential: "bot",
            registerWebhook: false,
            budgets: { dailyCostUsd: 20 },
          },
        ],
        groups: [
          group("platform", {
            monthlyCostUsd: 500,
            subgroups: [
              { group: "platform/backend", monthlyCostUsd: 200 },
              { group: "platform/frontend", monthlyCostUsd: 1 },
            ],
          }),
          group("platform/backend", { dailyTokens: 7 }),
          group("platform-ops", { monthlyCostUsd: 1 }),
          group("platform/quiet", undefined),
        ],
      }),
    );
    expect(
      runSpendCaps(config, "https://a.test", {
        path: "platform/backend/api",
        externalId: 1,
      }),
    ).toEqual({
      project: {
        dailyCostUsd: 20,
        dailyTokens: 50_000_000,
        monthlyTokens: 100,
      },
      groups: [
        { group: "platform", caps: { monthlyCostUsd: 500 } },
        { group: "platform/backend", caps: { monthlyCostUsd: 200 } },
        { group: "platform/backend", caps: { dailyTokens: 7 } },
      ],
    });
    expect(
      runSpendCaps(config, "https://b.test", {
        path: "platform/backend/api",
        externalId: 1,
      }),
    ).toEqual({
      project: { dailyCostUsd: 5, dailyTokens: 50_000_000, monthlyTokens: 100 },
      groups: [],
    });
  });
});

describe("runSpendCaps matching", () => {
  const config = host(
    { dailyCostUsd: 5 },
    forge({
      projects: [
        {
          project: "123",
          credential: "bot",
          registerWebhook: false,
          budgets: { dailyCostUsd: 1 },
        },
        {
          project: "Team/Busy",
          credential: "bot",
          registerWebhook: false,
          budgets: { dailyCostUsd: 2 },
        },
      ],
      groups: [group("Platform", { monthlyCostUsd: 9 })],
    }),
  );

  it("finds a projects entry by the Project's id or by its path in any case, and a Forge URL with extra slashes", () => {
    expect(
      runSpendCaps(config, "https://a.test//", {
        path: "team/by-id",
        externalId: 123,
      }).project.dailyCostUsd,
    ).toBe(1);
    expect(
      runSpendCaps(config, "https://a.test", {
        path: "team/busy",
        externalId: 7,
      }).project.dailyCostUsd,
    ).toBe(2);
    expect(
      runSpendCaps(config, "https://a.test", {
        path: "platform/app",
        externalId: 8,
      }).groups,
    ).toEqual([{ group: "Platform", caps: { monthlyCostUsd: 9 } }]);
  });

  it("counts the spend of a group named in another case", async () => {
    const { decision } = await decide(
      [{ path: "platform/a", calls: [priced(10)] }],
      { path: "platform/b" },
      config,
    );
    expect(decision).toMatchObject({ stopReason: "group_monthly_cap" });
  });
});

describe("spendingCap", () => {
  const platform = (caps: Forge["groups"][number]["budgets"]) =>
    host({}, forge({ groups: [group("platform", caps)] }));

  it("refuses a Run when a group cap is reached across two other Projects", async () => {
    const runs = [
      { path: "platform/a", calls: [priced(3)] },
      { path: "platform/b/c", calls: [priced(3)] },
    ];
    const { decision } = await decide(
      runs,
      { path: "platform/d" },
      platform({ monthlyCostUsd: 5 }),
    );
    expect(decision).toEqual({
      stopReason: "group_monthly_cap",
      notice:
        "The group `platform` reached its monthly cap ($5.00), so no Run starts until 2027-01-01 UTC.",
    });
    expect(
      (
        await decide(
          runs,
          { path: "platform/d" },
          platform({ dailyCostUsd: 5, dailyTokens: 1000 }),
        )
      ).decision,
    ).toEqual({
      stopReason: "group_daily_cap",
      notice:
        "The group `platform` reached its daily cap ($5.00 or 1,000 tokens of unpriced models), so no Run starts until the next UTC day.",
    });
  });

  it("counts neither a sibling group with the same prefix nor the same path on another Forge", async () => {
    const { decision } = await decide(
      [
        { path: "platform-ops/a", calls: [priced(100)] },
        { path: "platform/a", forge: "https://b.test", calls: [priced(100)] },
        { path: "platform/a", calls: [priced(1)] },
      ],
      { path: "platform/b" },
      platform({ monthlyCostUsd: 5 }),
    );
    expect(decision).toBeUndefined();
  });

  it("applies a subgroup cap only below the subgroup", async () => {
    const caps = platform({
      monthlyCostUsd: 500,
      subgroups: [{ group: "platform/backend", monthlyCostUsd: 2 }],
    });
    const runs = [{ path: "platform/backend/a", calls: [priced(3)] }];
    expect(
      (await decide(runs, { path: "platform/backend/b" }, caps)).decision,
    ).toMatchObject({
      stopReason: "group_monthly_cap",
      notice: expect.stringContaining("`platform/backend`"),
    });
    expect(
      (await decide(runs, { path: "platform/frontend/c" }, caps)).decision,
    ).toBeUndefined();
  });

  it("counts the UTC calendar month only", async () => {
    const caps = host({ monthlyCostUsd: 10 }, forge());
    const midnight = new Date("2026-12-01T00:30:00Z");
    const lastMonth = [
      { path: "team/app", calls: [priced(100, "2026-11-30T23:59:00Z")] },
    ];
    expect(
      (await decide(lastMonth, { path: "team/app" }, caps, midnight)).decision,
    ).toBeUndefined();
    const thisMonth = [
      { path: "team/app", calls: [priced(10, "2026-12-01T00:10:00Z")] },
    ];
    expect(
      (await decide(thisMonth, { path: "team/app" }, caps, midnight)).decision,
    ).toEqual({
      stopReason: "monthly_cap",
      notice:
        "The Project reached its monthly cap ($10.00), so no Run starts until 2027-01-01 UTC.",
    });
  });

  it("lets a projects entry raise the daily cap above the global one", async () => {
    const caps = host(
      { dailyCostUsd: 5 },
      forge({
        projects: [
          {
            project: "team/busy",
            credential: "bot",
            registerWebhook: false,
            budgets: { dailyCostUsd: 20 },
          },
        ],
      }),
    );
    expect(
      (
        await decide(
          [{ path: "team/busy", calls: [priced(10)] }],
          { path: "team/busy" },
          caps,
        )
      ).decision,
    ).toBeUndefined();
    expect(
      (
        await decide(
          [{ path: "team/other", calls: [priced(10)] }],
          { path: "team/other" },
          caps,
        )
      ).decision,
    ).toMatchObject({ stopReason: "daily_cap" });
  });

  it("counts monthlyTokens over unpriced calls only", async () => {
    const caps = host({ monthlyTokens: 100 }, forge());
    const pricedOnly = [
      { path: "team/app", calls: [{ input: 1000, output: 0, cost: 0.01 }] },
    ];
    expect(
      (await decide(pricedOnly, { path: "team/app" }, caps)).decision,
    ).toBeUndefined();
    const unpriced = [
      { path: "team/app", calls: [{ input: 60, output: 33, cost: null }] },
    ];
    expect(
      (await decide(unpriced, { path: "team/app" }, caps)).decision,
    ).toEqual({
      stopReason: "monthly_cap",
      notice:
        "The Project reached its monthly cap (100 tokens of unpriced models), so no Run starts until 2027-01-01 UTC.",
    });
  });

  it("counts unpriced tokens towards the daily cap until the next UTC day", async () => {
    const caps = host({ dailyTokens: 1000 }, forge());
    const unpriced = [
      {
        path: "team/app",
        calls: [{ input: 2000, output: 0, cost: null, at: today }],
      },
    ];
    expect(
      (await decide(unpriced, { path: "team/app" }, caps)).decision,
    ).toEqual({
      stopReason: "daily_cap",
      notice:
        "The Project reached its daily cap ($50.00 or 1,000 tokens of unpriced models), so no Run starts until the next UTC day.",
    });
    expect(
      (
        await decide(
          unpriced,
          { path: "team/app" },
          caps,
          new Date("2026-12-16T00:00:01Z"),
        )
      ).decision,
    ).toBeUndefined();
  });

  /** A Change Request with `runs` of the last hour, and the cap decision for one more Run of it. */
  async function decideHourly(
    runs: { state: string; kind?: string; cost?: number }[],
    budgets: Partial<Budgets>,
  ) {
    const { sql } = await seedRuns([{ path: "team/app", state: "queued" }]);
    const [cr] = await sql<{ id: string; projectId: string }[]>`
      select id, project_id as "projectId" from change_request`;
    for (const run of runs) {
      const [row] = await sql<{ id: string }[]>`
        insert into run (change_request_id, project_path, kind, state,
          not_before, max_wait_at, started_at)
        values (${cr?.id ?? 0}, 'team/app', ${run.kind ?? "review"}, ${run.state},
          now(), now(), now() - interval '10 minutes')
        returning id`;
      if (run.cost !== undefined)
        await sql`
          insert into model_call (run_id, role, model, input_tokens, output_tokens,
            cached_tokens, cache_write_tokens, cost)
          values (${row?.id ?? 0}, 'review', 'm', 1, 1, 0, 0, ${run.cost})`;
    }
    const [next] = await sql<{ id: string }[]>`
      select id from run where state = 'queued' order by id limit 1`;
    const result = await spendingCap(sql, host(budgets, forge()), {
      id: Number(next?.id),
      changeRequestId: Number(cr?.id),
      projectRowId: Number(cr?.projectId),
      baseUrl: "https://a.test",
      projectPath: "team/app",
      projectExternalId: 1,
    });
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }

  it("counts only Runs that entered running, of any kind but cleanup, towards the hourly Run cap", async () => {
    const notCounted = [
      { state: "skipped" },
      { state: "cancelled" },
      { state: "completed", kind: "cleanup" },
    ];
    expect(
      await decideHourly([{ state: "completed" }, ...notCounted], {
        hourlyRuns: 2,
      }),
    ).toBeUndefined();
    expect(
      await decideHourly(
        [{ state: "completed" }, { state: "failed", kind: "reply" }],
        { hourlyRuns: 2 },
      ),
    ).toEqual({
      stopReason: "hourly_cap",
      notice:
        "This Change Request reached its cap of 2 Runs per hour, so no Run starts for the rest of the hour.",
    });
  });

  it("stops further Runs once the Change Request spent the hourly cost cap, whatever their kind", async () => {
    const budgets = { hourlyRuns: 100, hourlyCostUsd: 1 };
    expect(
      await decideHourly([{ state: "completed", cost: 0.9 }], budgets),
    ).toBeUndefined();
    expect(
      await decideHourly(
        [
          { state: "completed", cost: 0.6 },
          { state: "completed", kind: "reply", cost: 0.4 },
        ],
        budgets,
      ),
    ).toEqual({
      stopReason: "hourly_cap",
      notice:
        "This Change Request reached its cost cap of $1.00 per hour, so no Run starts for the rest of the hour.",
    });
  });

  it("does not count a Run a cap refused towards hourlyRuns", async () => {
    const { sql } = await seedRuns([{ path: "team/app" }]);
    const [cr] = await sql<{ id: string; projectId: string }[]>`
      select id, project_id as "projectId" from change_request`;
    const [refused, next] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, stop_reason,
        not_before, max_wait_at, started_at)
      values
        (${cr?.id ?? 0}, 'team/app', 'review', 'skipped', 'monthly_cap', now(), now(), now()),
        (${cr?.id ?? 0}, 'team/app', 'review', 'queued', null, now(), now(), null)
      returning id`;
    expect(refused).toBeDefined();
    const result = await spendingCap(sql, host({ hourlyRuns: 1 }, forge()), {
      id: Number(next?.id),
      changeRequestId: Number(cr?.id),
      projectRowId: Number(cr?.projectId),
      baseUrl: "https://a.test",
      projectPath: "team/app",
      projectExternalId: 1,
    });
    expect(result).toEqual({ ok: true, value: undefined });
  });
});
