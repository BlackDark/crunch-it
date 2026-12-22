import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { startScript } from "../test-support/cli.ts";
import {
  aborted,
  gate,
  resilienceHarness,
} from "../test-support/resilience.ts";
import { sleep, workerTiming } from "../test-support/scheduling.ts";

const workerProcessPath = fileURLToPath(
  new URL("../test-support/worker-process.ts", import.meta.url),
);

describe("graceful shutdown", () => {
  it("SIGTERM mid-Run leaves a retry_wait Run that another worker claims at once with no attempt used", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    const child = startScript(workerProcessPath, [], {
      DATABASE_URL: h.databaseUrl,
    });
    onTestFinished(async () => {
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "completed", attempt: 1 })]);
  });

  it("stopping a worker lets a publishing Run finish", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    const finish = gate();
    const signals: boolean[] = [];
    const worker = h.worker("w1", async (_run, _lease, control) => {
      await control.startPublishing(async () => ({ findings: 1 }));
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "completed" })]);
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
    await expect
      .poll(() => h.runRows(id))
      .toEqual([expect.objectContaining({ state: "cancelled", attempt: 1 })]);
  });

  it("stopping a worker whose publishing transaction fails still releases the Run and runs the shutdown hook", async () => {
    const h = await resilienceHarness();
    const id = await h.changeRequest();
    await h.schedule({ kind: "review", window: "command", explicit: true }, id);
    const staging = gate();
    const fail = gate();
    let hookRan = false;
    const worker = h.worker(
      "w1",
      async (_run, _lease, control) => {
        await control.startPublishing(async () => {
          staging.open();
          await fail.opened;
          throw new Error("staging failed");
        });
        return { state: "completed" };
      },
      h.sql,
      {
        async onShutdown() {
          hookRan = true;
        },
      },
    );
    await staging.opened;

    const stopping = worker.stop();
    fail.open();
    await stopping;

    expect(hookRan).toBe(true);
    expect(await h.runRows(id)).toEqual([
      expect.objectContaining({ state: "retry_wait", attempt: 1 }),
    ]);
  });
});
