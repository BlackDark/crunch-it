import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { collectMetrics } from "../metrics/metrics.ts";
import { claimNext } from "../scheduling/claim.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import type { VisibleProject } from "./access.ts";
import {
  acknowledgeRun,
  activeRuns,
  attentionRuns,
  type FinishedQuery,
  finishedRuns,
  latestReviews,
  queueSummary,
} from "./runs.ts";

type Lease = { owner: string; inMs: number };

async function estate() {
  const sql = postgres(await createMigratedTestDatabase(), {
    max: 2,
    onnotice: () => {},
  });
  onTestFinished(() => sql.end());
  const [forge] = await sql<{ id: string }[]>`
    insert into forge_instance (kind, base_url) values ('gitlab', 'https://gitlab.test') returning id`;
  const [credential] = await sql<{ id: string }[]>`
    insert into forge_credential (forge_instance_id, name, secret_ref)
    values (${forge?.id ?? 0}, 'bot', 'BOT_TOKEN') returning id`;
  const projects: VisibleProject[] = [];
  for (const [externalId, path, accessLevel] of [
    [1, "acme/app", 40],
    [2, "acme/web", 20],
    [3, "other/secret", 0],
  ] as const) {
    const [row] = await sql<{ id: string }[]>`
      insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
      values (${forge?.id ?? 0}, ${credential?.id ?? 0}, ${externalId}, ${path}, false)
      returning id`;
    projects.push({ id: Number(row?.id), externalId, path, accessLevel });
  }
  const [app, web, secret] = projects as [
    VisibleProject,
    VisibleProject,
    VisibleProject,
  ];
  let iid = 0;
  /** A Change Request, its lease ending `inMs` from now when given. */
  const changeRequest = async (project: VisibleProject, lease?: Lease) => {
    iid += 1;
    const [row] = await sql<{ id: string }[]>`
      insert into change_request (project_id, iid, title, state, lease_owner,
        lease_expires_at)
      values (${project.id}, ${iid}, ${`CR ${iid}`}, 'opened', ${lease?.owner ?? null},
        ${lease ? sql`now() + ${lease.inMs}::int * interval '1 millisecond'` : null})
      returning id`;
    return Number(row?.id);
  };
  /** A Run due `dueInMs` from now (negative: due since then). */
  const run = async (
    changeRequestId: number,
    fields: {
      state: string;
      dueInMs: number;
      kind?: string;
      error?: string;
      stopReason?: string;
      createdAt?: string;
    },
  ) => {
    const at = sql`now() + ${fields.dueInMs}::int * interval '1 millisecond'`;
    const [row] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, error, stop_reason,
        not_before, max_wait_at, created_at, started_at)
      values (${changeRequestId}, 'p', ${fields.kind ?? "review"}, ${fields.state},
        ${fields.error ?? null}, ${fields.stopReason ?? null}, ${at}, ${at},
        ${fields.createdAt ?? sql`now()`},
        ${fields.state === "queued" ? null : sql`now() - interval '2 minutes'`})
      returning id`;
    return Number(row?.id);
  };
  return { sql, projects, app, web, secret, changeRequest, run };
}

describe("activeRuns", () => {
  it("gives positions in the order claimNext claims, the lost worker's Run first", async () => {
    const e = await estate();
    const lost = { owner: "dead-host:1:a", inMs: -30_000 };
    const queued = await e.run(await e.changeRequest(e.app), {
      state: "queued",
      dueInMs: -50_000,
    });
    const retry = await e.run(await e.changeRequest(e.web), {
      state: "retry_wait",
      dueInMs: -10_000,
    });
    const publishing = await e.run(await e.changeRequest(e.app), {
      state: "publishing",
      dueInMs: -5_000,
    });
    const hidden = await e.run(await e.changeRequest(e.secret), {
      state: "queued",
      dueInMs: -40_000,
    });
    const running = await e.run(await e.changeRequest(e.app, lost), {
      state: "running",
      dueInMs: -300_000,
    });
    const both = await e.changeRequest(e.web);
    const first = await e.run(both, { state: "queued", dueInMs: -20_000 });
    const behind = await e.run(both, {
      state: "queued",
      kind: "reply",
      dueInMs: -60_000,
    });

    const active = await activeRuns(e.sql, e.projects.slice(0, 2));
    const claimed: number[] = [];
    for (let i = 0; ; i++) {
      const next = await claimNext(e.sql, `w${i}:1:x`, 60_000);
      if (!next) break;
      claimed.push(next.kind === "run" ? next.claim.run.id : next.reaped.runId);
    }

    expect(claimed).toEqual([
      running,
      publishing,
      retry,
      behind,
      queued,
      hidden,
    ]);
    expect(
      active.waiting.map((w) => [w.id, w.position, w.reason, w.hiddenAhead]),
    ).toEqual([
      [running, 1, "worker_lost", 0],
      [publishing, 2, "worker", 0],
      [retry, 3, "worker", 0],
      [behind, 4, "worker", 0],
      [queued, 5, "worker", 0],
      [first, null, "blocked", 0],
    ]);
    expect(active.waiting.find((w) => w.id === first)?.blockedBy).toBe(behind);
    expect(active.waitingElsewhere).toBe(1);
  });

  it("counts hidden Runs between visible ones as ahead", async () => {
    const e = await estate();
    for (const dueInMs of [-90_000, -80_000])
      await e.run(await e.changeRequest(e.secret), {
        state: "queued",
        dueInMs,
      });
    const mine = await e.run(await e.changeRequest(e.app), {
      state: "queued",
      dueInMs: -70_000,
    });
    await e.run(await e.changeRequest(e.secret), {
      state: "queued",
      dueInMs: -60_000,
    });

    const active = await activeRuns(e.sql, [e.app]);

    expect(active.waiting).toEqual([
      expect.objectContaining({ id: mine, position: 3, hiddenAhead: 2 }),
    ]);
    expect(active.waitingElsewhere).toBe(3);
  });

  it("names the reason of each waiting Run, and the worker and errors for Maintainers only", async () => {
    const e = await estate();
    const live = { owner: "worker-7.internal:12:abc", inMs: 60_000 };
    const coalescing = await e.run(await e.changeRequest(e.app), {
      state: "queued",
      dueInMs: 40_000,
    });
    const retry = await e.run(await e.changeRequest(e.app), {
      state: "retry_wait",
      dueInMs: 15_000,
      error: "model answered 529 at llm.internal",
    });
    const publishWait = await e.run(await e.changeRequest(e.app), {
      state: "publishing",
      dueInMs: 30_000,
    });
    const busy = await e.changeRequest(e.app, live);
    const running = await e.run(busy, { state: "running", dueInMs: -120_000 });
    const blocked = await e.run(busy, {
      state: "queued",
      kind: "reply",
      dueInMs: -5_000,
    });
    const leased = await e.run(await e.changeRequest(e.app, live), {
      state: "queued",
      dueInMs: -5_000,
    });
    const lost = await e.run(
      await e.changeRequest(e.app, { owner: "gone:1:x", inMs: -8_000 }),
      { state: "publishing", dueInMs: -60_000 },
    );
    const waitingOnRetry = await e.changeRequest(e.web);
    const behindRetry = await e.run(waitingOnRetry, {
      state: "queued",
      dueInMs: -5_000,
    });
    const failed = await e.run(waitingOnRetry, {
      state: "retry_wait",
      dueInMs: 20_000,
      error: "boom",
    });

    const active = await activeRuns(e.sql, e.projects.slice(0, 2));
    const byId = new Map(active.waiting.map((w) => [w.id, w]));

    expect(active.running).toEqual([
      expect.objectContaining({ id: running, worker: "worker-7.internal" }),
    ]);
    expect(active.running[0]?.elapsedMs).toBeGreaterThanOrEqual(119_000);
    expect(byId.get(coalescing)).toMatchObject({
      reason: "coalescing",
      position: null,
      waitedMs: null,
    });
    expect(byId.get(coalescing)?.dueInMs).toBeGreaterThan(35_000);
    expect(byId.get(retry)).toMatchObject({
      reason: "retry",
      error: "model answered 529 at llm.internal",
    });
    expect(byId.get(retry)?.dueInMs).toBeGreaterThan(10_000);
    expect(byId.get(publishWait)).toMatchObject({ reason: "publish_wait" });
    expect(byId.get(blocked)).toMatchObject({
      reason: "blocked",
      blockedBy: running,
    });
    expect(byId.get(leased)).toMatchObject({ reason: "leased" });
    expect(byId.get(lost)).toMatchObject({
      reason: "worker_lost",
      position: 1,
    });
    // Since the lease expired, not since the Run became due.
    expect(byId.get(lost)?.waitedMs).toBeGreaterThanOrEqual(8_000);
    expect(byId.get(lost)?.waitedMs).toBeLessThan(30_000);
    expect(byId.get(behindRetry)).toMatchObject({
      reason: "blocked",
      blockedBy: failed,
    });
    expect(byId.get(failed)).toMatchObject({ reason: "retry", error: null });

    const reporter = await activeRuns(e.sql, [{ ...e.app, accessLevel: 20 }]);
    expect(reporter.running[0]?.worker).toBeNull();
    expect(reporter.waiting.find((w) => w.id === retry)?.error).toBeNull();
  });
});

describe("queueSummary", () => {
  it("counts the whole queue as the metrics gauges do", async () => {
    const e = await estate();
    await e.run(await e.changeRequest(e.secret), {
      state: "queued",
      dueInMs: -90_000,
    });
    await e.run(await e.changeRequest(e.app), {
      state: "retry_wait",
      dueInMs: -10_000,
    });
    await e.run(await e.changeRequest(e.app), {
      state: "queued",
      dueInMs: 30_000,
    });
    await e.run(
      await e.changeRequest(e.web, { owner: "w:1:x", inMs: 60_000 }),
      { state: "running", dueInMs: -60_000 },
    );
    const [{ now } = { now: new Date() }] = await e.sql<{ now: Date }[]>`
      select now()`;

    const summary = await queueSummary(e.sql, now);
    const metrics = await collectMetrics(e.sql, { projectLabels: false, now });

    expect(summary).toMatchObject({ running: 1, waiting: 2 });
    expect(summary.oldestWaitMs).toBeGreaterThanOrEqual(90_000);
    expect(metrics).toContain("crunch_it_queue_due_runs 2\n");
    expect(metrics).toContain(
      `crunch_it_queue_oldest_due_age_seconds ${(summary.oldestWaitMs ?? 0) / 1000}\n`,
    );
  });
});

describe("finished Runs", () => {
  const december: FinishedQuery = {
    since: new Date("2026-12-01T00:00:00Z"),
    until: new Date("2027-01-01T00:00:00Z"),
    attention: false,
    page: 1,
  };

  it("lists finished Runs of visible Projects newest first, filtered and paged", async () => {
    const e = await estate();
    const cr = await e.changeRequest(e.app);
    const at = (day: number) =>
      `2026-12-${String(day).padStart(2, "0")}T10:00:00Z`;
    const ids = [];
    for (let day = 1; day <= 14; day++)
      ids.push(
        await e.run(cr, { state: "completed", dueInMs: 0, createdAt: at(day) }),
      );
    for (let day = 1; day <= 14; day++)
      ids.push(
        await e.run(cr, { state: "skipped", dueInMs: 0, createdAt: at(day) }),
      );
    const failed = await e.run(cr, {
      state: "failed",
      dueInMs: 0,
      stopReason: "error",
      createdAt: at(27),
    });
    const capped = await e.run(await e.changeRequest(e.web), {
      state: "skipped",
      dueInMs: 0,
      stopReason: "daily_cap",
      createdAt: at(28),
    });
    await e.run(cr, { state: "queued", dueInMs: 0, createdAt: at(29) });
    await e.run(await e.changeRequest(e.secret), {
      state: "failed",
      dueInMs: 0,
      createdAt: at(29),
    });
    await e.run(cr, { state: "failed", dueInMs: 0, createdAt: "2026-11-30" });
    const visible = e.projects.slice(0, 2);
    const list = (query: Partial<FinishedQuery>) =>
      finishedRuns(e.sql, visible, { ...december, ...query });

    const one = await list({});
    const two = await list({ page: 2 });
    expect(one.total).toBe(30);
    expect(one.rows.slice(0, 2).map((r) => r.id)).toEqual([capped, failed]);
    expect(one.rows[0]).toMatchObject({
      changeRequest: { iid: 2 },
      project: { path: "acme/web" },
    });
    expect(new Set([...one.rows, ...two.rows].map((r) => r.id)).size).toBe(30);
    expect((await list({ state: "failed" })).rows.map((r) => r.id)).toEqual([
      failed,
    ]);
    expect(
      (await list({ stopReason: "daily_cap" })).rows.map((r) => r.id),
    ).toEqual([capped]);
    expect((await list({ attention: true })).rows.map((r) => r.id)).toEqual([
      capped,
      failed,
    ]);
    expect((await list({ project: e.web.id })).total).toBe(1);
  });

  it("leaves out silent skips unless asked for them or their stop reason", async () => {
    const e = await estate();
    const cr = await e.changeRequest(e.app);
    const createdAt = "2026-12-05T10:00:00Z";
    const completed = await e.run(cr, {
      state: "completed",
      dueInMs: 0,
      createdAt,
    });
    const capped = await e.run(cr, {
      state: "skipped",
      stopReason: "daily_cap",
      dueInMs: 0,
      createdAt,
    });
    const ignored = await e.run(cr, {
      state: "skipped",
      stopReason: "ignored_author",
      dueInMs: 0,
      createdAt,
    });
    const list = async (query: Partial<FinishedQuery>) =>
      (await finishedRuns(e.sql, [e.app], { ...december, ...query })).rows
        .map((r) => r.id)
        .sort((a, b) => a - b);

    expect(await list({})).toEqual([completed, capped]);
    expect(await list({ silent: true })).toEqual([completed, capped, ignored]);
    expect(await list({ stopReason: "ignored_author" })).toEqual([ignored]);
  });

  it("gives the newest five Runs of the last seven days that need attention", async () => {
    const e = await estate();
    const cr = await e.changeRequest(e.app);
    const now = new Date();
    const ago = (days: number) =>
      new Date(now.getTime() - days * 86_400_000).toISOString();
    const recent = [];
    for (let day = 1; day <= 6; day++)
      recent.push(
        await e.run(cr, {
          state: day % 2 ? "budget_exceeded" : "skipped",
          stopReason: day % 2 ? "budget_exceeded" : "hourly_cap",
          dueInMs: 0,
          createdAt: ago(day),
        }),
      );
    await e.run(cr, { state: "failed", dueInMs: 0, createdAt: ago(8) });
    await e.run(cr, {
      state: "skipped",
      stopReason: "draft",
      dueInMs: 0,
      createdAt: ago(0.5),
    });
    await e.run(await e.changeRequest(e.secret), {
      state: "failed",
      dueInMs: 0,
      createdAt: ago(0.5),
    });

    const attention = await attentionRuns(e.sql, [e.app], now);

    expect(attention.total).toBe(6);
    expect(attention.runs.map((r) => r.id)).toEqual(recent.slice(0, 5));
  });
});

describe("attentionRuns", () => {
  it("counts the same seven UTC days as the Runs page's shortest range", async () => {
    const e = await estate();
    const cr = await e.changeRequest(e.app);
    const failed = { state: "failed", dueInMs: 0 };
    await e.run(cr, { ...failed, createdAt: "2026-12-17T23:59:59Z" });
    const first = await e.run(cr, {
      ...failed,
      createdAt: "2026-12-18T00:00:00Z",
    });

    const attention = await attentionRuns(
      e.sql,
      [e.app],
      new Date("2026-12-24T22:00:00Z"),
    );

    expect(attention.total).toBe(1);
    expect(attention.runs.map((r) => r.id)).toEqual([first]);
  });
});

describe("latestReviews", () => {
  it("gives the five Reviews that completed last, of visible Projects only", async () => {
    const e = await estate();
    const cr = await e.changeRequest(e.app);
    const reviews = [];
    for (let i = 0; i < 6; i++)
      reviews.push(
        await e.run(cr, {
          state: "completed",
          kind: i === 2 ? "full_review" : "review",
          dueInMs: 0,
        }),
      );
    await e.run(cr, { state: "completed", kind: "reply", dueInMs: 0 });
    await e.run(cr, { state: "failed", dueInMs: 0 });
    await e.run(cr, {
      state: "skipped",
      stopReason: "ignored_author",
      dueInMs: 0,
    });
    await e.run(await e.changeRequest(e.secret), {
      state: "completed",
      dueInMs: 0,
    });
    for (const [i, id] of reviews.entries())
      await e.sql`update run set finished_at = now() - ${10 - i}::int * interval '1 minute' where id = ${id}`;

    const latest = await latestReviews(e.sql, [e.app]);

    expect(latest.map((r) => r.id)).toEqual(reviews.slice(1).reverse());
  });
});

describe("acknowledging a Run", () => {
  const maintainer = async () => 40;

  it("hides it from Needs attention for everyone, lists it as acknowledged, and shows it again after undo", async () => {
    const e = await estate();
    const cr = await e.changeRequest(e.app);
    const handled = await e.run(cr, { state: "failed", dueInMs: 0 });
    const open = await e.run(cr, { state: "budget_exceeded", dueInMs: 0 });
    const now = new Date();
    const listed = async (acknowledged: boolean) =>
      (
        await finishedRuns(e.sql, [e.app], {
          since: new Date(now.getTime() - 86_400_000),
          until: new Date(now.getTime() + 60_000),
          attention: true,
          acknowledged,
          page: 1,
        })
      ).rows.map((r) => ({ id: r.id, by: r.acknowledgedBy }));

    expect(
      await acknowledgeRun(e.sql, [e.app], maintainer, handled, "ada"),
    ).toEqual({
      ok: true,
      value: undefined,
    });
    await acknowledgeRun(e.sql, [e.app], maintainer, handled, "bob");

    expect(
      (await attentionRuns(e.sql, [e.app], now)).runs.map((r) => r.id),
    ).toEqual([open]);
    expect(await listed(false)).toEqual([{ id: open, by: null }]);
    expect(await listed(true)).toEqual([{ id: handled, by: "ada" }]);

    await acknowledgeRun(e.sql, [e.app], maintainer, handled, null);
    expect((await attentionRuns(e.sql, [e.app], now)).total).toBe(2);
  });

  it("refuses a Developer, a Run of a hidden Project and a Run that needs no attention", async () => {
    const e = await estate();
    const failedWeb = await e.run(await e.changeRequest(e.web), {
      state: "failed",
      dueInMs: 0,
    });
    const failedSecret = await e.run(await e.changeRequest(e.secret), {
      state: "failed",
      dueInMs: 0,
    });
    const completed = await e.run(await e.changeRequest(e.app), {
      state: "completed",
      dueInMs: 0,
    });

    expect(
      await acknowledgeRun(e.sql, [e.web], maintainer, failedWeb, "dev"),
    ).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(
      await acknowledgeRun(
        e.sql,
        [e.app, e.web],
        maintainer,
        failedSecret,
        "ada",
      ),
    ).toEqual({ ok: false, error: "not found" });
    expect(
      await acknowledgeRun(e.sql, [e.app], maintainer, completed, "ada"),
    ).toEqual({
      ok: false,
      error: "not needing attention",
    });
  });
});
