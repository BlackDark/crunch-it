import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startScript } from "../test-support/cli.ts";
import {
  deferCleanup,
  harness,
  runCleanups,
  sleep,
  workerTiming,
} from "../test-support/scheduling.ts";
import type { RunControl, RunNotice } from "./worker.ts";

const workerProcessPath = fileURLToPath(
  new URL("../test-support/worker-process.ts", import.meta.url),
);

function aborted(control: RunControl) {
  return new Promise<void>((resolve) => {
    if (control.signal.aborted) resolve();
    control.signal.addEventListener("abort", () => resolve());
  });
}

function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

afterEach(runCleanups);

type RunRow = {
  id: number;
  kind: string;
  state: string;
  attempt: number;
  waitMs: number;
};

async function resilienceHarness() {
  const base = await harness();
  const { sql } = base;

  async function runRows(changeRequestId: number) {
    return sql<RunRow[]>`
      select id::int, kind, state, attempt,
             (extract(epoch from not_before - now()) * 1000)::int as "waitMs"
      from run where change_request_id = ${changeRequestId} order by id`;
  }

  async function makeDue(runId: number) {
    await sql`update run set not_before = now() where id = ${runId}`;
  }

  async function killedRun(
    changeRequestId: number,
    run: {
      state: "running" | "publishing";
      kind?: string;
      attempt?: number;
      cancelRequested?: boolean;
      plan?: unknown;
      publishAttempts?: number;
    },
  ) {
    const [row] = await sql<{ id: number }[]>`
      insert into run
        (change_request_id, kind, state, attempt, not_before, max_wait_at,
         cancel_requested_at, plan, publish_attempts, started_at)
      values (${changeRequestId}, ${run.kind ?? "review"}, ${run.state},
              ${run.attempt ?? 1}, now(), now(),
              ${run.cancelRequested ? sql`now()` : null},
              ${run.plan === undefined ? null : sql.json(run.plan as never)},
              ${run.publishAttempts ?? 0}, now())
      returning id::int`;
    await sql`
      update change_request set lease_owner = 'killed-pod', lease_epoch = 1,
        lease_expires_at = now() - interval '1 second'
      where id = ${changeRequestId}`;
    return row?.id ?? 0;
  }

  const notices: RunNotice[] = [];
  const onRunNotice = async (notice: RunNotice) => {
    notices.push(notice);
  };

  return { ...base, runRows, makeDue, killedRun, notices, onRunNotice };
}

describe("retrying failed Runs", () => {
  it("retries wait 15 and then 60 seconds, and the third failure is final", async () => {
    const {
      changeRequest,
      schedule,
      worker,
      runRows,
      makeDue,
      executions,
      sql,
      notices,
      onRunNotice,
    } = await resilienceHarness();
    const id = await changeRequest();
    await schedule({ kind: "review", window: "command", explicit: true }, id);
    worker(
      "w1",
      async () => ({ state: "failed", error: "model timeout" }),
      sql,
      { onRunNotice },
    );

    await expect
      .poll(() => runRows(id))
      .toEqual([expect.objectContaining({ state: "retry_wait", attempt: 2 })]);
    const [first] = await runRows(id);
    expect(first?.waitMs).toBeGreaterThan(14_000);
    expect(first?.waitMs).toBeLessThanOrEqual(15_000);

    await makeDue(first?.id ?? 0);
    await expect
      .poll(() => runRows(id))
      .toEqual([expect.objectContaining({ state: "retry_wait", attempt: 3 })]);
    const [second] = await runRows(id);
    expect(second?.waitMs).toBeGreaterThan(59_000);
    expect(second?.waitMs).toBeLessThanOrEqual(60_000);

    await makeDue(second?.id ?? 0);
    await expect
      .poll(() => runRows(id))
      .toEqual([expect.objectContaining({ state: "failed", attempt: 3 })]);
    expect(executions.map((run) => run.attempt)).toEqual([1, 2, 3]);
    expect(notices.map((notice) => notice.state)).toEqual([
      "retry_wait",
      "retry_wait",
    ]);
  });
});

describe("reaping Runs whose lease expired", () => {
  it("a killed running Run is settled once into retry_wait before a queued Run starts, then runs again", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    const killed = await h.killedRun(id, { state: "running" });
    await h.schedule({ kind: "reply", window: "command", explicit: true }, id);
    for (const owner of ["w1", "w2", "w3"]) {
      h.worker(owner, undefined, h.sql, { onRunNotice: h.onRunNotice });
    }

    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({
          kind: "review",
          state: "retry_wait",
          attempt: 2,
        }),
        expect.objectContaining({ kind: "reply", state: "queued" }),
      ]);
    await sleep(300);
    expect(h.executions).toEqual([]);
    expect(h.notices).toEqual([
      { runId: killed, changeRequestId: id, state: "retry_wait" },
    ]);

    await h.makeDue(killed);
    await expect.poll(() => h.executions.length).toBe(2);
    expect(h.executions.map((run) => [run.kind, run.attempt])).toEqual([
      ["review", 2],
      ["reply", 1],
    ]);
  });

  it("a killed running Run whose cancellation was requested ends cancelled", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.killedRun(id, { state: "running", cancelRequested: true });
    await h.schedule({ kind: "reply", window: "command", explicit: true }, id);
    h.worker("w1");

    await expect.poll(() => h.executions.length).toBe(1);
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ kind: "review", state: "cancelled" }),
      expect.objectContaining({ kind: "reply", state: "completed" }),
    ]);
  });

  it("a killed running Run on its last attempt ends failed and is reported once", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    const killed = await h.killedRun(id, { state: "running", attempt: 3 });
    h.worker("w1", undefined, h.sql, { onRunNotice: h.onRunNotice });
    h.worker("w2", undefined, h.sql, { onRunNotice: h.onRunNotice });

    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "failed", attempt: 3 })]);
    await sleep(300);
    expect(h.notices).toEqual([
      { runId: killed, changeRequestId: id, state: "failed" },
    ]);
    expect(h.executions).toEqual([]);
  });
});

describe("resuming publishing Runs", () => {
  it("a killed publishing Run is resumed from its plan by exactly one reaper before a queued Run starts", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.killedRun(id, {
      state: "publishing",
      plan: { findings: 2 },
      publishAttempts: 1,
    });
    await h.schedule({ kind: "reply", window: "command", explicit: true }, id);
    for (const owner of ["w1", "w2", "w3"]) h.worker(owner);

    await expect.poll(() => h.executions.length).toBe(2);
    await sleep(300);
    expect(h.executions.map((run) => [run.kind, run.plan])).toEqual([
      ["review", { findings: 2 }],
      ["reply", null],
    ]);
    expect(h.executions[1]?.start).toBeGreaterThanOrEqual(
      h.executions[0]?.end ?? Infinity,
    );
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ kind: "review", state: "completed" }),
      expect.objectContaining({ kind: "reply", state: "completed" }),
    ]);
  });

  it("a transient Forge error while publishing backs off, honours Retry-After and resumes once due", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    let calls = 0;
    h.worker("w1", async (_run, _lease, control) => {
      calls += 1;
      if (calls > 1) return { state: "completed" };
      expect(await control.startPublishing({ findings: 1 })).toBe(true);
      return { state: "publish_retry", error: "502", retryAfterMs: 30_000 };
    });

    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "publishing" })]);
    const [backedOff] = await h.runRows(id);
    expect(backedOff?.waitMs).toBeGreaterThan(29_000);
    await h.schedule({ kind: "reply", window: "command", explicit: true }, id);
    await sleep(300);
    expect(h.executions).toHaveLength(1);

    await h.makeDue(backedOff?.id ?? 0);
    await expect.poll(() => h.executions.length).toBe(3);
    expect(h.executions.map((run) => [run.kind, run.plan])).toEqual([
      ["review", null],
      ["review", { findings: 1 }],
      ["reply", null],
    ]);
  });

  it("a publishing Run out of publish attempts ends failed and is reported", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    const killed = await h.killedRun(id, {
      state: "publishing",
      plan: {},
      publishAttempts: 5,
    });
    h.worker("w1", undefined, h.sql, { onRunNotice: h.onRunNotice });

    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "failed" })]);
    expect(h.notices).toEqual([
      { runId: killed, changeRequestId: id, state: "failed" },
    ]);
    expect(h.executions).toEqual([]);
  });
});

describe("cancelling Runs on a newer push", () => {
  const fullReview = {
    kind: "full_review",
    window: "command",
    explicit: true,
    overrides: { minSeverity: "high" },
  } as const;

  it("a push cancels a running review, which publishes nothing, and the next Run keeps the full review and its overrides", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule(fullReview, id);
    const published: boolean[] = [];
    h.worker("w1", async (_run, _lease, control) => {
      if (h.executions.length === 0) {
        void h.push(id, "sha-1");
        await aborted(control);
        published.push(await control.startPublishing({ findings: 1 }));
      }
      return { state: "completed" };
    });

    await expect.poll(() => h.executions.length).toBe(2);
    expect(published).toEqual([false]);
    expect(h.executions[1]).toEqual(
      expect.objectContaining({
        kind: "full_review",
        explicit: true,
        overrides: { minSeverity: "high" },
        headSha: "sha-1",
      }),
    );
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ state: "cancelled" }),
      expect.objectContaining({ state: "completed" }),
    ]);
  });

  it("the owner hears of a cancellation through NOTIFY before its next poll", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    let heardAfterMs = 0;
    h.worker(
      "w1",
      async (_run, _lease, control) => {
        const pushed = Date.now();
        await h.push(id, "sha-1");
        await aborted(control);
        heardAfterMs = Date.now() - pushed;
        return { state: "completed" };
      },
      h.sql,
      { timing: { ...workerTiming, pollMs: 60_000 } },
    );

    await expect.poll(() => heardAfterMs).toBeGreaterThan(0);
    expect(heardAfterMs).toBeLessThan(1000);
  });

  it("the owner learns of a cancellation by polling when the notification is missed", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    h.worker("w1", async (run, _lease, control) => {
      await h.sql`update run set cancel_requested_at = now() where id = ${run.id}`;
      await aborted(control);
      return { state: "completed" };
    });

    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "cancelled" })]);
  });

  it("a push during a reply Run does not cancel it", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "reply", window: "command", explicit: true }, id);
    const finish = gate();
    const cancelled: boolean[] = [];
    h.worker("w1", async (run, _lease, control) => {
      if (run.kind === "reply") {
        await finish.opened;
        cancelled.push(control.signal.aborted);
        cancelled.push(!(await control.startPublishing({ replies: 1 })));
      }
      return { state: "completed" };
    });
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ kind: "reply", state: "running" })]);
    await h.push(id, "sha-1");
    await sleep(200);
    finish.open();

    await expect.poll(() => h.executions.length).toBe(2);
    expect(cancelled).toEqual([false, false]);
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ kind: "reply", state: "completed" }),
      expect.objectContaining({ kind: "review", state: "completed" }),
    ]);
  });

  it("a Run in publishing finishes after a push and the next Run follows", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    const finish = gate();
    const signals: boolean[] = [];
    h.worker("w1", async (_run, _lease, control) => {
      if (h.executions.length > 0) return { state: "completed" };
      await control.startPublishing({ findings: 1 });
      await finish.opened;
      signals.push(control.signal.aborted);
      return { state: "completed" };
    });
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "publishing" })]);
    await h.push(id, "sha-1");
    await sleep(200);
    finish.open();

    await expect.poll(() => h.executions.length).toBe(2);
    expect(signals).toEqual([false]);
    expect(h.executions[1]).toEqual(
      expect.objectContaining({ kind: "review", headSha: "sha-1" }),
    );
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ state: "completed" }),
      expect.objectContaining({ state: "completed" }),
    ]);
  });
});

describe("superseding a Run waiting to retry", () => {
  it("a push after a failed full review supersedes it and keeps the full review and its overrides", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule(
      {
        kind: "full_review",
        window: "command",
        explicit: true,
        overrides: { minSeverity: "high" },
      },
      id,
    );
    h.worker("w1", async () =>
      h.executions.length === 0
        ? { state: "failed", error: "model timeout" }
        : { state: "completed" },
    );
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "retry_wait" })]);
    await h.push(id, "sha-1");

    await expect.poll(() => h.executions.length).toBe(2);
    expect(h.executions[1]).toEqual(
      expect.objectContaining({
        kind: "full_review",
        explicit: true,
        overrides: { minSeverity: "high" },
        attempt: 1,
        headSha: "sha-1",
      }),
    );
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ state: "superseded" }),
      expect.objectContaining({ state: "completed" }),
    ]);
  });

  it("a review queued explicitly right after a failed Run is not held behind its retry", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    h.worker("w1", async () =>
      h.executions.length === 0
        ? { state: "failed", error: "model timeout" }
        : { state: "completed" },
    );
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "retry_wait" })]);
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);

    await expect.poll(() => h.executions.length).toBe(2);
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ state: "superseded" }),
      expect.objectContaining({ state: "completed" }),
    ]);
  });

  it("a Run that fails while another of its kind class is queued waits in retry_wait beside it", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "reply", window: "command", explicit: true }, id);
    h.worker("w1", async () => {
      await h.schedule({ kind: "reply", window: "reply", explicit: true }, id);
      return { state: "failed", error: "model timeout" };
    });

    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({
          kind: "reply",
          state: "retry_wait",
          attempt: 2,
        }),
        expect.objectContaining({ kind: "reply", state: "queued" }),
      ]);
  });
});

describe("merging, closing and reopening", () => {
  it("a merge during retry_wait cancels the Run at once and queues a cleanup Run that runs", async () => {
    const h = await resilienceHarness();
    const id = await h.deliver("merge-request-open", () => {});
    await h.makeDue((await h.runRows(id))[0]?.id ?? 0);
    const cleanups: number[] = [];
    h.worker(
      "w1",
      async () => ({ state: "failed", error: "model timeout" }),
      h.sql,
      {
        async cleanup(run) {
          cleanups.push(run.id);
          return { state: "completed" };
        },
      },
    );
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({ kind: "review", state: "retry_wait" }),
      ]);

    await h.deliver("merge-request-merge", () => {});

    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({ kind: "review", state: "cancelled" }),
        expect.objectContaining({ kind: "cleanup", state: "completed" }),
      ]);
    expect(cleanups).toHaveLength(1);
  });

  it("a close cancels queued Runs, asks running ones to stop and cleans up after them", async () => {
    const h = await resilienceHarness();
    const id = await h.deliver("merge-request-open", () => {});
    await h.schedule({ kind: "reply", window: "command", explicit: true }, id);
    h.worker("w1", async (_run, _lease, control) => {
      await aborted(control);
      return { state: "completed" };
    });
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({ kind: "review", state: "queued" }),
        expect.objectContaining({ kind: "reply", state: "running" }),
      ]);

    await h.deliver("merge-request-close", () => {});

    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({ kind: "review", state: "cancelled" }),
        expect.objectContaining({ kind: "reply", state: "cancelled" }),
        expect.objectContaining({ kind: "cleanup", state: "completed" }),
      ]);
  });

  it("a cleanup Run on a paused draft change request is not skipped", async () => {
    const h = await resilienceHarness();
    const id = await h.deliver("merge-request-open", () => {});
    await h.sql`update change_request set paused = true, draft = true where id = ${id}`;
    await h.deliver("merge-request-close", () => {});
    h.worker("w1");

    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({ kind: "review", state: "cancelled" }),
        expect.objectContaining({ kind: "cleanup", state: "completed" }),
      ]);
  });

  it("a reopen cancels a queued cleanup Run", async () => {
    const h = await resilienceHarness();
    const id = await h.deliver("merge-request-open", () => {});
    await h.makeDue((await h.runRows(id))[0]?.id ?? 0);
    const finish = gate();
    h.worker("w1", async () => {
      await finish.opened;
      return { state: "completed" };
    });
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ kind: "review", state: "running" })]);
    await h.deliver("merge-request-close", () => {});
    await h.deliver("merge-request-reopen", () => {});
    finish.open();

    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({ kind: "review", state: "cancelled" }),
        expect.objectContaining({ kind: "cleanup", state: "cancelled" }),
        expect.objectContaining({ kind: "review", state: "completed" }),
      ]);
  });
});

describe("graceful shutdown", () => {
  it("SIGTERM mid-Run leaves a retry_wait Run that another worker claims at once with no attempt used", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    const child = startScript(workerProcessPath, [], {
      DATABASE_URL: h.databaseUrl,
    });
    deferCleanup(async () => {
      child.kill("SIGKILL");
    });
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk;
    });
    const exited = new Promise<number | null>((resolve) =>
      child.on("exit", resolve),
    );
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    await expect.poll(() => output, { timeout: 5000 }).toMatch(/running \d+/);
    h.worker("w2", undefined, h.sql, {
      timing: { ...workerTiming, pollMs: 60_000 },
    });

    const signalled = Date.now();
    child.kill("SIGTERM");

    expect(await exited).toBe(0);
    expect(output).toMatch(/stopped \d+/);
    await expect.poll(() => h.executions.length).toBe(1);
    expect(h.executions[0]).toEqual(
      expect.objectContaining({ owner: "w2", attempt: 1 }),
    );
    expect(h.executions[0]?.start).toBeLessThan(signalled + 1000);
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ state: "completed", attempt: 1 }),
    ]);
  });

  it("stopping a worker lets a publishing Run finish", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    const finish = gate();
    const signals: boolean[] = [];
    const worker = h.worker("w1", async (_run, _lease, control) => {
      await control.startPublishing({ findings: 1 });
      await finish.opened;
      signals.push(control.signal.aborted);
      return { state: "completed" };
    });
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "publishing" })]);

    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    await sleep(200);
    expect(stopped).toBe(false);
    finish.open();
    await stopping;

    expect(signals).toEqual([false]);
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ state: "completed" }),
    ]);
  });

  it("stopping a worker ends a Run whose cancellation was requested as cancelled and then runs the shutdown hook", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "reply", window: "command", explicit: true }, id);
    const finish = gate();
    const events: string[] = [];
    const worker = h.worker(
      "w1",
      async (run, _lease, control) => {
        await h.sql`update run set cancel_requested_at = now() where id = ${run.id}`;
        await finish.opened;
        await aborted(control);
        events.push("run stopped");
        return { state: "completed" };
      },
      h.sql,
      {
        timing: { ...workerTiming, pollMs: 60_000 },
        async onShutdown() {
          events.push("shutdown hook");
        },
      },
    );
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "running" })]);

    const stopping = worker.stop();
    finish.open();
    await stopping;

    expect(events).toEqual(["run stopped", "shutdown hook"]);
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ state: "cancelled", attempt: 1 }),
    ]);
  });
});
