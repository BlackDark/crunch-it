import { afterEach, describe, expect, it } from "vitest";
import { harness, runCleanups, sleep } from "../test-support/scheduling.ts";
import type { RunNotice } from "./worker.ts";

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
    },
  ) {
    const [row] = await sql<{ id: number }[]>`
      insert into run
        (change_request_id, kind, state, attempt, not_before, max_wait_at,
         cancel_requested_at, plan, started_at)
      values (${changeRequestId}, ${run.kind ?? "review"}, ${run.state},
              ${run.attempt ?? 1}, now(), now(),
              ${run.cancelRequested ? sql`now()` : null},
              ${run.plan === undefined ? null : sql.json(run.plan as never)}, now())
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
    const { changeRequest, schedule, worker, runRows, makeDue, executions } =
      await resilienceHarness();
    const id = await changeRequest();
    await schedule({ kind: "review", window: "command", explicit: true }, id);
    worker("w1", async () => ({ state: "failed", error: "model timeout" }));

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
