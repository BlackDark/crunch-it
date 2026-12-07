import { afterEach, describe, expect, it } from "vitest";
import {
  aborted,
  gate,
  resilienceHarness,
} from "../test-support/resilience.ts";
import {
  runCleanups,
  sleep,
  workerTiming,
} from "../test-support/scheduling.ts";

afterEach(runCleanups);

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
        published.push(
          (await control.startPublishing(async () => ({ findings: 1 }))) !==
            undefined,
        );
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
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
        cancelled.push(
          (await control.startPublishing(async () => ({ replies: 1 }))) ===
            undefined,
        );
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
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
      await control.startPublishing(async () => ({ findings: 1 }));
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([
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
