import type { Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { holdLease, type Lease, type LeaseTiming } from "./lease.ts";
import { type Overrides, type RunKind, runChannel } from "./scheduler.ts";

export type { Lease } from "./lease.ts";

export type LiveState = {
  state: string | null;
  draft: boolean | null;
  labels: string[];
  headSha: string | null;
  baseSha: string | null;
};

export type ChangeRequestRef = { id: number; projectId: number; iid: number };

export type LiveStateReader = (
  changeRequest: ChangeRequestRef,
  signal: AbortSignal,
) => Promise<Result<LiveState>>;

export type ClaimedRun = {
  id: number;
  changeRequestId: number;
  kind: RunKind;
  explicit: boolean;
  overrides: Overrides;
  authorisedHeadSha: string | null;
  attempt: number;
  headSha: string | null;
  baseSha: string | null;
};

export type RunOutcome = {
  state: "completed" | "failed" | "budget_exceeded" | "cancelled";
  stopReason?: string;
  error?: string;
};
export type RunExecution = (
  run: ClaimedRun,
  lease: Lease,
) => Promise<RunOutcome>;

export type WorkerTiming = LeaseTiming & { pollMs: number };

export const defaultWorkerTiming: WorkerTiming = {
  leaseMs: 60_000,
  heartbeatMs: 15_000,
  marginMs: 20_000,
  pollMs: 5_000,
};

export type WorkerDeps = {
  sql: Sql;
  owner: string;
  readLiveState: LiveStateReader;
  execute: RunExecution;
  timing?: WorkerTiming;
};

export const retryDelaysMs = [15_000, 60_000];

export const completeRun: RunExecution = async () => ({ state: "completed" });

// Stands in for the live Forge read until the adapter exists (#7).
export function rowLiveState(sql: Sql): LiveStateReader {
  return async (changeRequest) => {
    const [row] = await sql<
      { state: string | null; draft: boolean | null; headSha: string | null }[]
    >`
      select state, draft, head_sha as "headSha"
      from change_request where id = ${changeRequest.id}`;
    return row
      ? { ok: true, value: { ...row, labels: [], baseSha: null } }
      : { ok: false, error: `change request ${changeRequest.id} not found` };
  };
}

type ClaimRow = {
  id: string;
  changeRequestId: string;
  kind: RunKind;
  explicit: boolean;
  overrides: Overrides;
  authorisedHeadSha: string | null;
  attempt: number;
  projectId: string;
  iid: string;
  isFork: boolean | null;
  paused: boolean;
  epoch: string;
};

type Claim = {
  run: ClaimedRun;
  changeRequest: ChangeRequestRef & { isFork: boolean; paused: boolean };
  epoch: number;
  claimedAt: number;
};

async function claimRun(
  sql: Sql,
  owner: string,
  leaseMs: number,
): Promise<Claim | undefined> {
  const claimedAt = Date.now();
  return sql.begin(async (tx) => {
    const [candidate] = await tx<Omit<ClaimRow, "epoch">[]>`
      select r.id, r.change_request_id as "changeRequestId", r.kind, r.explicit,
             r.overrides, r.authorised_head_sha as "authorisedHeadSha", r.attempt,
             cr.project_id as "projectId", cr.iid, cr.is_fork as "isFork", cr.paused
      from run r join change_request cr on cr.id = r.change_request_id
      where r.state in ('retry_wait', 'queued') and r.not_before <= now()
        and (cr.lease_owner is null or cr.lease_expires_at <= now())
        and not exists (
          select 1 from run active
          where active.change_request_id = r.change_request_id
            and active.state in ('running', 'publishing', 'retry_wait')
            and active.id <> r.id
            and (r.state = 'queued' or active.state <> 'retry_wait'))
      order by r.state = 'queued', r.not_before, r.id
      limit 1
      for update of r, cr skip locked`;
    if (!candidate) return undefined;
    const [lease] = await tx<{ epoch: string }[]>`
      update change_request set
        lease_owner = ${owner},
        lease_expires_at = now() + ${leaseMs}::int * interval '1 millisecond',
        lease_heartbeat_at = now(),
        lease_epoch = lease_epoch + 1
      where id = ${candidate.changeRequestId}
        and (lease_owner is null or lease_expires_at <= now())
      returning lease_epoch as epoch`;
    if (!lease) return undefined;
    await tx`
      update run set state = 'running', started_at = now()
      where id = ${candidate.id}`;
    const changeRequestId = Number(candidate.changeRequestId);
    return {
      run: {
        id: Number(candidate.id),
        changeRequestId,
        kind: candidate.kind,
        explicit: candidate.explicit,
        overrides: candidate.overrides,
        authorisedHeadSha: candidate.authorisedHeadSha,
        attempt: candidate.attempt,
        headSha: null,
        baseSha: null,
      },
      changeRequest: {
        id: changeRequestId,
        projectId: Number(candidate.projectId),
        iid: Number(candidate.iid),
        isFork: candidate.isFork === true,
        paused: candidate.paused,
      },
      epoch: Number(lease.epoch),
      claimedAt,
    };
  });
}

type SkipReason = "draft" | "paused" | "fork" | "authorised_head_moved";

function skipReason(claim: Claim, live: LiveState): SkipReason | undefined {
  const { run, changeRequest } = claim;
  if (run.kind === "cleanup") return undefined;
  if (run.authorisedHeadSha !== null && live.headSha !== run.authorisedHeadSha)
    return "authorised_head_moved";
  if (run.explicit) return undefined;
  if (live.draft === true) return "draft";
  if (changeRequest.paused) return "paused";
  if (changeRequest.isFork) return "fork";
  return undefined;
}

type Ending = Omit<RunOutcome, "state"> & {
  state: RunOutcome["state"] | "skipped";
};

type SettledRow = {
  attempt: number;
  maxAttempts: number;
  cancelRequested: boolean;
};

type Transition = {
  state: Ending["state"] | "retry_wait";
  attempt: number;
  delayMs: number | null;
};

function retryDelay(attempt: number) {
  return retryDelaysMs[Math.min(attempt, retryDelaysMs.length) - 1] ?? 0;
}

function transition(row: SettledRow, ending: Ending): Transition {
  const stay = { attempt: row.attempt, delayMs: null };
  if (ending.state !== "failed") return { state: ending.state, ...stay };
  if (row.cancelRequested) return { state: "cancelled", ...stay };
  if (row.attempt >= row.maxAttempts) return { state: "failed", ...stay };
  return {
    state: "retry_wait",
    attempt: row.attempt + 1,
    delayMs: retryDelay(row.attempt),
  };
}

async function endRun(
  sql: Sql,
  owner: string,
  claim: Claim,
  ending: Ending,
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [released] = await tx`
      update change_request set
        lease_owner = null, lease_expires_at = null, lease_heartbeat_at = null
      where id = ${claim.changeRequest.id}
        and lease_owner = ${owner} and lease_epoch = ${claim.epoch}
      returning id`;
    if (!released) return false;
    const [row] = await tx<SettledRow[]>`
      select attempt, max_attempts as "maxAttempts",
             cancel_requested_at is not null as "cancelRequested"
      from run where id = ${claim.run.id} for update`;
    if (!row) return false;
    const next = transition(row, ending);
    await tx`
      update run set
        state = ${next.state}, attempt = ${next.attempt},
        not_before = case when ${next.delayMs}::int is null then not_before
          else now() + ${next.delayMs}::int * interval '1 millisecond' end,
        stop_reason = ${ending.stopReason ?? null},
        error = ${ending.error ?? null}, head_sha = ${claim.run.headSha},
        base_sha = ${claim.run.baseSha},
        finished_at = case when ${next.state} = 'retry_wait' then null else now() end
      where id = ${claim.run.id}`;
    await tx`select pg_notify(${runChannel}, ${String(claim.changeRequest.id)})`;
    return true;
  });
}

async function processClaim(
  deps: WorkerDeps,
  timing: WorkerTiming,
  claim: Claim,
) {
  const { sql, owner } = deps;
  const held = holdLease(
    sql,
    { changeRequestId: claim.changeRequest.id, owner, epoch: claim.epoch },
    timing,
    claim.claimedAt,
  );
  try {
    const live = await deps.readLiveState(
      claim.changeRequest,
      held.lease.signal,
    );
    if (held.lease.signal.aborted) return;
    if (!live.ok) {
      await endRun(sql, owner, claim, { state: "failed", error: live.error });
      return;
    }
    claim.run.headSha = live.value.headSha;
    claim.run.baseSha = live.value.baseSha;
    const skipped = skipReason(claim, live.value);
    if (skipped) {
      await endRun(sql, owner, claim, {
        state: "skipped",
        stopReason: skipped,
      });
      return;
    }
    let ending: Ending;
    try {
      ending = await deps.execute(claim.run, held.lease);
    } catch (error) {
      ending = { state: "failed", error: (error as Error).message };
    }
    if (held.lease.signal.aborted) return;
    await endRun(sql, owner, claim, ending);
  } finally {
    held.stop();
  }
}

export function startWorker(deps: WorkerDeps) {
  const timing = deps.timing ?? defaultWorkerTiming;
  let stopped = false;
  let wake: (() => void) | undefined;
  const listening = deps.sql.listen(runChannel, () => wake?.());

  function idle() {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, timing.pollMs);
      function done() {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = done;
    });
  }

  const loop = (async () => {
    while (!stopped) {
      let claim: Claim | undefined;
      try {
        claim = await claimRun(deps.sql, deps.owner, timing.leaseMs);
        if (claim) await processClaim(deps, timing, claim);
      } catch (error) {
        console.error(`worker: ${(error as Error).message}`);
      }
      if (!claim && !stopped) await idle();
    }
  })();

  return {
    async stop() {
      stopped = true;
      wake?.();
      await loop;
      await (await listening).unlisten();
    },
  };
}
