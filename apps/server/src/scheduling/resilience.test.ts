import { afterEach, describe, expect, it } from "vitest";
import { harness, runCleanups } from "../test-support/scheduling.ts";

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

  return { ...base, runRows, makeDue };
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
