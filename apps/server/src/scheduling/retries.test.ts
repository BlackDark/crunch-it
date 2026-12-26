import { describe, expect, it } from "vitest";
import { resilienceHarness } from "../test-support/resilience.ts";
import { sleep } from "../test-support/scheduling.ts";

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
      "failed",
    ]);
  });

  it("skips onRunNotice when execution already updated the Status Comment", async () => {
    const {
      changeRequest,
      schedule,
      worker,
      runRows,
      sql,
      notices,
      onRunNotice,
    } = await resilienceHarness();
    const id = await changeRequest();
    await schedule({ kind: "review", window: "command", explicit: true }, id);
    worker(
      "w1",
      async () => ({
        state: "failed",
        error: "model timeout",
        statusWritten: true,
      }),
      sql,
      { onRunNotice },
    );

    await expect
      .poll(() => runRows(id))
      .toEqual([expect.objectContaining({ state: "retry_wait", attempt: 2 })]);
    expect(notices).toEqual([]);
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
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
      expect(
        await control.startPublishing(async () => ({ findings: 1 })),
      ).toEqual({ findings: 1 });
      return { state: "publish_retry", error: "502", retryAfterMs: 30_000 };
    });

    await expect
      .poll(() => h.runRows(id))
      .toEqual([
        expect.objectContaining({
          state: "publishing",
          waitMs: expect.toSatisfy((ms: number) => ms > 29_000),
        }),
      ]);
    const [backedOff] = await h.runRows(id);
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
