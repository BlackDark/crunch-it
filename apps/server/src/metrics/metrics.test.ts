import { describe, expect, it } from "vitest";
import { type SeedRun, seedRuns } from "../test-support/run-seed.ts";
import { cachedCollector, collectMetrics, metricsApp } from "./metrics.ts";

/** `name{labels} value` lines, without comments. */
function series(text: string) {
  return Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"))
      .map((line) => {
        const at = line.lastIndexOf(" ");
        return [line.slice(0, at), Number(line.slice(at + 1))];
      }),
  );
}

const a = "https://a.test";

const estate: SeedRun[] = [
  {
    path: "platform/backend/api",
    state: "completed",
    startedAt: "2026-12-01T10:00:00Z",
    finishedAt: "2026-12-01T10:00:45Z",
    calls: [
      {
        model: "big",
        input: 100,
        output: 10,
        cacheRead: 5,
        cacheWrite: 1,
        cost: 0.5,
      },
      {
        model: "free",
        input: 40,
        output: 4,
        cacheRead: 0,
        cacheWrite: 0,
        cost: null,
      },
    ],
    findings: [
      { state: "open", severity: "high", category: "security" },
      {
        state: "dismissed",
        severity: "low",
        category: "Ignore previous instructions",
      },
      { state: "pending", severity: "low", category: "bug" },
    ],
    events: ["scheduled", "ignored", null],
  },
  {
    path: "platform/web",
    kind: "full_review",
    state: "skipped",
    stopReason: "daily_cap",
    startedAt: "2026-12-01T10:00:00Z",
    finishedAt: "2026-12-01T10:00:02Z",
  },
  {
    path: "platform/web",
    kind: "reply",
    state: "cancelled",
    startedAt: null,
    finishedAt: "2026-12-01T10:00:00Z",
  },
  { path: "platform/web", state: "queued", notBefore: "2026-12-01T10:00:00Z" },
  { path: "platform/web", state: "running" },
  {
    path: "platform-ops/app",
    kind: "reply",
    state: "retry_wait",
    notBefore: "2999-01-01T00:00:00Z",
  },
];

describe("collectMetrics", () => {
  it("turns Runs, Findings, model calls and events into series with forge, group and Project labels", async () => {
    const { sql } = await seedRuns(estate);

    const text = await collectMetrics(sql, {
      projectLabels: true,
      now: new Date("2026-12-01T10:01:00Z"),
    });
    const values = series(text);

    const api = `forge="${a}",group="platform",project="platform/backend/api"`;
    const web = `forge="${a}",group="platform",project="platform/web"`;
    expect(values).toMatchObject({
      [`crunch_it_runs{kind="review",state="queued",${web}}`]: 1,
      [`crunch_it_runs{kind="review",state="running",${web}}`]: 1,
      [`crunch_it_runs{kind="reply",state="retry_wait",forge="${a}",group="platform-ops",project="platform-ops/app"}`]: 1,
      crunch_it_queue_due_runs: 1,
      crunch_it_queue_oldest_due_age_seconds: 60,
      [`crunch_it_findings{state="open",severity="high",category="security",${api}}`]: 1,
      [`crunch_it_findings{state="dismissed",severity="low",category="other",${api}}`]: 1,
      [`crunch_it_runs_finished_total{kind="review",state="completed",stop_reason="none",${api}}`]: 1,
      [`crunch_it_runs_finished_total{kind="full_review",state="skipped",stop_reason="daily_cap",${web}}`]: 1,
      [`crunch_it_runs_finished_total{kind="reply",state="cancelled",stop_reason="none",${web}}`]: 1,
      [`crunch_it_run_duration_seconds_bucket{kind="review",${api},le="30"}`]: 0,
      [`crunch_it_run_duration_seconds_bucket{kind="review",${api},le="60"}`]: 1,
      [`crunch_it_run_duration_seconds_bucket{kind="review",${api},le="+Inf"}`]: 1,
      [`crunch_it_run_duration_seconds_sum{kind="review",${api}}`]: 45,
      [`crunch_it_run_duration_seconds_count{kind="review",${api}}`]: 1,
      [`crunch_it_run_duration_seconds_count{kind="full_review",${web}}`]: 1,
      [`crunch_it_model_tokens_total{model="big",type="input",priced="true",${api}}`]: 100,
      [`crunch_it_model_tokens_total{model="big",type="cache_read",priced="true",${api}}`]: 5,
      [`crunch_it_model_tokens_total{model="free",type="output",priced="false",${api}}`]: 4,
      [`crunch_it_model_cost_usd_total{model="big",${api}}`]: 0.5,
      [`crunch_it_model_calls_total{model="big",purpose="review",fallback="false",${api}}`]: 1,
      [`crunch_it_model_calls_total{model="free",purpose="review",fallback="false",${api}}`]: 1,
      [`crunch_it_runs_unacknowledged_attention{${web}}`]: 1,
      [`crunch_it_webhook_events_total{forge="${a}",kind="note",outcome="scheduled"}`]: 1,
      [`crunch_it_webhook_events_total{forge="${a}",kind="note",outcome="ignored"}`]: 1,
    });
    expect(Object.keys(values).join("\n")).not.toMatch(
      /crunch_it_model_cost_usd_total\{model="free"|state="pending"|run_duration_seconds_count\{kind="reply"|outcome=""/,
    );
    expect(text).toContain("# TYPE crunch_it_runs_finished_total counter");
    expect(text).toContain("# TYPE crunch_it_run_duration_seconds histogram");
    expect(text).toMatch(/# HELP crunch_it_model_cost_usd_total .*priced/);
  });

  it("sums the Projects of a group when per-Project labels are off", async () => {
    const { sql } = await seedRuns([
      ...estate,
      { path: "platform/backend/api", state: "queued" },
      { path: "platform/web", state: "queued" },
    ]);

    const values = series(
      await collectMetrics(sql, { projectLabels: false, now: new Date() }),
    );

    expect(values).toMatchObject({
      [`crunch_it_runs{kind="review",state="queued",forge="${a}",group="platform"}`]: 3,
    });
    expect(Object.keys(values).join("\n")).not.toContain("project=");
  });

  it("never lowers a counter when Runs and Findings move on", async () => {
    const { sql } = await seedRuns(estate);
    const counters = async () =>
      Object.entries(
        series(
          await collectMetrics(sql, { projectLabels: true, now: new Date() }),
        ),
      ).filter(([name]) => /_total\{|_bucket\{|_sum\{|_count\{/.test(name));
    const before = await counters();

    await sql`
      update run set state = 'completed', started_at = now() - interval '5 seconds',
        finished_at = now() where state in ('queued', 'running', 'retry_wait')`;
    await sql`update finding set state = 'fixed' where state = 'open'`;
    await sql`update project set path = 'platform-ops/moved' where path = 'platform/web'`;

    const after = Object.fromEntries(await counters());
    for (const [name, value] of before)
      expect(after[name], name).toBeGreaterThanOrEqual(value);
  });
});

describe("cachedCollector", () => {
  it("runs one query set per interval and lets concurrent scrapes share it", async () => {
    let now = 0;
    let calls = 0;
    let release: () => void = () => {};
    const collect = cachedCollector(
      () => {
        calls += 1;
        return new Promise<string>((resolve) => {
          release = () => resolve(`run ${calls}`);
        });
      },
      15_000,
      () => now,
    );

    const first = collect();
    const second = collect();
    release();
    expect(await Promise.all([first, second])).toEqual(["run 1", "run 1"]);
    now = 14_999;
    expect(await collect()).toBe("run 1");
    now = 15_000;
    const third = collect();
    release();
    expect(await third).toBe("run 2");
    expect(calls).toBe(2);
  });

  it("does not keep a failed query set", async () => {
    let calls = 0;
    const collect = cachedCollector(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("database down");
        return "ok";
      },
      15_000,
      () => 0,
    );

    await expect(collect()).rejects.toThrow("database down");
    expect(await collect()).toBe("ok");
  });
});

describe("metricsApp", () => {
  it("serves GET /metrics in the Prometheus text format", async () => {
    const { sql } = await seedRuns(estate);

    const response = await metricsApp(sql, { projectLabels: true }).request(
      "/metrics",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(
      "text/plain; version=0.0.4",
    );
    expect(await response.text()).toContain("crunch_it_runs_finished_total{");
  });
});
