import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import {
  deferCleanup,
  harness,
  runCleanups,
  schedulerTiming,
  sleep,
  workerTiming,
} from "../test-support/scheduling.ts";
import { startTcpProxy } from "../test-support/tcp-proxy.ts";
import { type RunExecution, rowLiveState, startWorker } from "./worker.ts";

afterEach(runCleanups);

describe("scheduling and claiming Runs", () => {
  it("three pushes inside the window produce one Run on the newest head", async () => {
    const { executions, changeRequest, push, worker } = await harness();
    const id = await changeRequest();
    await push(id, "sha-1");
    await push(id, "sha-2");
    await push(id, "sha-3");
    worker("w1");
    await expect.poll(() => executions.length).toBe(1);
    await sleep(500);
    expect(executions).toEqual([
      expect.objectContaining({
        changeRequestId: id,
        kind: "review",
        explicit: false,
        headSha: "sha-3",
      }),
    ]);
  });

  it("a maximum wait forces a Run while pushes keep coming", async () => {
    const { executions, changeRequest, push, worker } = await harness();
    const id = await changeRequest();
    worker("w1");
    const firstPush = Date.now();
    for (let i = 1; executions.length === 0 && i <= 30; i++) {
      await push(id, `sha-${i}`);
      await sleep(100);
    }
    expect(executions).toHaveLength(1);
    expect(executions[0]?.start).toBeLessThan(
      firstPush + schedulerTiming.maxWaitMs + 500,
    );
  });

  it("a push after a queued full review keeps the kind and its overrides", async () => {
    const { executions, changeRequest, push, schedule, worker } =
      await harness();
    const id = await changeRequest();
    await schedule(
      {
        kind: "full_review",
        window: "push",
        explicit: true,
        overrides: { minSeverity: "high" },
      },
      id,
    );
    await push(id, "sha-1");
    worker("w1");
    await expect.poll(() => executions.length).toBe(1);
    expect(executions[0]).toEqual(
      expect.objectContaining({
        kind: "full_review",
        explicit: true,
        overrides: { minSeverity: "high" },
        headSha: "sha-1",
      }),
    );
  });

  it("a command pulls a queued Run forward and never later", async () => {
    const { executions, changeRequest, push, schedule, worker } =
      await harness();
    const id = await changeRequest();
    await push(id, "sha-1");
    await schedule({ kind: "review", window: "command", explicit: true }, id);
    const commanded = Date.now();
    await push(id, "sha-2");
    worker("w1");
    await expect.poll(() => executions.length).toBe(1);
    expect(executions[0]?.start).toBeLessThan(
      commanded + schedulerTiming.windowMs.push,
    );
    expect(executions[0]).toEqual(
      expect.objectContaining({ explicit: true, headSha: "sha-2" }),
    );
  });

  it("an explicit review on a draft runs and a later push keeps it explicit", async () => {
    const { executions, changeRequest, push, schedule, worker } =
      await harness();
    const id = await changeRequest({ draft: true });
    await schedule({ kind: "review", window: "command", explicit: true }, id);
    await push(id, "sha-1");
    worker("w1");
    await expect.poll(() => executions.length).toBe(1);
    expect(executions[0]).toEqual(
      expect.objectContaining({ explicit: true, headSha: "sha-1" }),
    );
  });

  it("an automatic Run claimed just before a pause is skipped", async () => {
    const { sql, executions, changeRequest, push, runs, worker } =
      await harness();
    const id = await changeRequest();
    await push(id, "sha-1");
    const rowState = rowLiveState(sql);
    worker("w1", undefined, sql, {
      readLiveState: async (ref, signal) => {
        await sql`update change_request set paused = true where id = ${ref.id}`;
        return rowState(ref, signal);
      },
    });
    await expect
      .poll(() => runs(id))
      .toEqual([{ kind: "review", state: "skipped", stopReason: "paused" }]);
    expect(executions).toEqual([]);
  });

  it.each([
    ["draft", { draft: true }],
    ["paused", { paused: true }],
    ["fork", { isFork: true }],
  ])(
    "an automatic Run on a %s change request is skipped silently",
    async (reason, fields) => {
      const { executions, changeRequest, push, runs, worker } = await harness();
      const id = await changeRequest(fields);
      await push(id, "sha-1");
      worker("w1");
      await expect
        .poll(() => runs(id))
        .toEqual([{ kind: "review", state: "skipped", stopReason: reason }]);
      expect(executions).toEqual([]);
    },
  );

  it("a question is not lost when a push lands right after it", async () => {
    const { executions, changeRequest, push, schedule, worker } =
      await harness();
    const id = await changeRequest();
    await schedule({ kind: "reply", window: "reply", explicit: true }, id);
    await push(id, "sha-1");
    worker("w1");
    await expect.poll(() => executions.length).toBe(2);
    expect(executions.map((run) => run.kind).sort()).toEqual([
      "reply",
      "review",
    ]);
  });

  it.each(["running", "publishing", "retry_wait"])(
    "a claim waits while another Run of the change request is %s",
    async (state) => {
      const { sql, executions, changeRequest, schedule, worker } =
        await harness();
      const id = await changeRequest();
      const [active] = await sql<{ id: string }[]>`
        insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at)
        values (${id}, 'group/app', 'review', ${state}, now() + interval '1 hour', now())
        returning id`;
      await schedule({ kind: "reply", window: "command", explicit: true }, id);
      worker("w1");
      await sleep(300);
      expect(executions).toEqual([]);
      await sql`update run set state = 'cancelled' where id = ${active?.id ?? 0}`;
      await expect.poll(() => executions.length).toBe(1);
    },
  );

  it("a push leaves a Run authorised for one head untouched", async () => {
    const { executions, changeRequest, push, schedule, worker } =
      await harness();
    const id = await changeRequest({ isFork: true });
    await push(id, "sha-1");
    await schedule(
      {
        kind: "full_review",
        window: "command",
        explicit: true,
        authorisedHeadSha: "sha-1",
      },
      id,
    );
    await push(id, "sha-1");
    worker("w1");
    await expect.poll(() => executions.length).toBe(1);
    expect(executions[0]).toEqual(
      expect.objectContaining({
        kind: "full_review",
        explicit: true,
        authorisedHeadSha: "sha-1",
        headSha: "sha-1",
      }),
    );
  });

  it("a Run authorised for an older head ends skipped", async () => {
    const { executions, changeRequest, push, schedule, runs, worker } =
      await harness();
    const id = await changeRequest({ isFork: true });
    await schedule(
      {
        kind: "review",
        window: "command",
        explicit: true,
        authorisedHeadSha: "sha-0",
      },
      id,
    );
    await push(id, "sha-1");
    worker("w1");
    await expect
      .poll(() => runs(id))
      .toEqual([
        {
          kind: "review",
          state: "skipped",
          stopReason: "authorised_head_moved",
        },
      ]);
    expect(executions).toEqual([]);
  });
});

describe("worker loops", () => {
  it("two workers never run the same change request at once", async () => {
    const { executions, changeRequest, push, schedule, worker } =
      await harness();
    const ids = [await changeRequest(), await changeRequest()];
    for (const id of ids) {
      await push(id, "sha-1");
      await schedule({ kind: "reply", window: "command", explicit: true }, id);
      await schedule(
        { kind: "cleanup", window: "command", explicit: false },
        id,
      );
    }
    const slow: RunExecution = async () => {
      await sleep(150);
      return { state: "completed" };
    };
    worker("w1", slow);
    worker("w2", slow);
    await expect.poll(() => executions.length, { timeout: 5000 }).toBe(6);
    for (const id of ids) {
      const runsOfOne = executions
        .filter((run) => run.changeRequestId === id)
        .sort((a, b) => a.start - b.start);
      for (const [index, run] of runsOfOne.slice(1).entries()) {
        expect(run.start).toBeGreaterThanOrEqual(runsOfOne[index]?.end ?? 0);
      }
    }
    expect(new Set(executions.map((run) => run.owner))).toEqual(
      new Set(["w1", "w2"]),
    );
  });

  it("a NOTIFY wakes an idle worker before its next poll", async () => {
    const { sql, executions, changeRequest, schedule } = await harness();
    const id = await changeRequest();
    const started = startWorker({
      sql,
      owner: "w1",
      readLiveState: rowLiveState(sql),
      timing: { ...workerTiming, pollMs: 60_000 },
      async execute(run) {
        executions.push({ ...run, owner: "w1", start: Date.now(), end: 0 });
        return { state: "completed" };
      },
    });
    deferCleanup(() => started.stop());
    await sleep(200);
    await schedule({ kind: "review", window: "command", explicit: true }, id);
    await expect.poll(() => executions.length, { timeout: 2000 }).toBe(1);
  });

  it("a worker whose connection drops stops before its lease can expire", async () => {
    const { databaseUrl, sql, executions, changeRequest, schedule, worker } =
      await harness();
    const id = await changeRequest();
    const url = new URL(databaseUrl);
    const proxy = await startTcpProxy({
      host: url.hostname,
      port: Number(url.port),
    });
    deferCleanup(() => proxy.close());
    url.port = String(proxy.port);
    const proxied = postgres(url.toString(), {
      max: 2,
      onnotice: () => {},
      connect_timeout: 1,
    });
    deferCleanup(() => proxied.end({ timeout: 0 }));

    let abortedAt = 0;
    let verifiedAfterAbort: boolean | undefined;
    worker(
      "w1",
      (_, lease) =>
        new Promise((resolve) => {
          lease.signal.addEventListener("abort", async () => {
            abortedAt = Date.now();
            verifiedAfterAbort = await lease.verify();
            resolve({ state: "completed" });
          });
        }),
      proxied,
    );
    await schedule({ kind: "review", window: "command", explicit: true }, id);
    await expect
      .poll(async () => {
        const [row] = await sql`
          select lease_owner from change_request where id = ${id}`;
        return row?.lease_owner;
      })
      .toBe("w1");
    const [lease] = await sql<{ expiresAt: Date }[]>`
      select lease_expires_at as "expiresAt" from change_request where id = ${id}`;
    worker("w2");
    proxy.cut();

    await expect.poll(() => abortedAt, { timeout: 3000 }).toBeGreaterThan(0);
    expect(abortedAt).toBeLessThan(lease?.expiresAt.getTime() ?? 0);
    await expect.poll(() => verifiedAfterAbort).toBe(false);
    await sleep(
      Math.max(0, (lease?.expiresAt.getTime() ?? 0) - Date.now()) + 500,
    );
    expect(executions.filter((run) => run.owner === "w2")).toEqual([]);
  });
});

describe("webhook ingress into Runs", () => {
  it("an opened merge request becomes a Run on its head", async () => {
    const { executions, deliver, worker } = await harness();
    const id = await deliver("merge-request-open", () => {});
    worker("w1");
    await expect.poll(() => executions.length).toBe(1);
    expect(executions[0]).toEqual(
      expect.objectContaining({
        changeRequestId: id,
        kind: "review",
        explicit: false,
        headSha: "f72f019a807f81a800bbd4a621b2b411e91c2ca7",
      }),
    );
  });

  it("an automatic Run on a fork merge request is skipped silently", async () => {
    const { executions, deliver, runs, worker } = await harness();
    const id = await deliver("merge-request-open", (attributes) => {
      attributes.source_project_id = 99;
    });
    worker("w1");
    await expect
      .poll(() => runs(id))
      .toEqual([{ kind: "review", state: "skipped", stopReason: "fork" }]);
    expect(executions).toEqual([]);
  });
});
