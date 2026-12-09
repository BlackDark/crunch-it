import type { RunControl, RunNotice } from "../scheduling/worker.ts";
import { harness } from "./scheduling.ts";

export function aborted(control: RunControl) {
  return new Promise<void>((resolve) => {
    if (control.signal.aborted) resolve();
    control.signal.addEventListener("abort", () => resolve());
  });
}

export function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

type RunRow = {
  id: number;
  kind: string;
  state: string;
  attempt: number;
  waitMs: number;
};

export async function resilienceHarness() {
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
        (change_request_id, project_path, kind, state, attempt, not_before, max_wait_at,
         cancel_requested_at, plan, publish_attempts, started_at)
      values (${changeRequestId}, 'group/app', ${run.kind ?? "review"}, ${run.state},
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
