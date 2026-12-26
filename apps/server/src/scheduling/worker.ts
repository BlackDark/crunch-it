import type { Result } from "@crunch-it/core";
import type postgres from "postgres";
import type { Sql } from "../db/client.ts";
import {
  applyTransition,
  type Claim,
  claimNext,
  release,
  releaseLease,
  type Settled,
} from "./claim.ts";
import { holdLease, type Lease, type LeaseTiming } from "./lease.ts";
import { type Overrides, type RunKind, runChannel } from "./scheduler.ts";
import type { RunStopReason } from "./stop-reasons.ts";
import { afterEnding, type Ending, type SettlingRun } from "./transitions.ts";
import { createWakeup } from "./wakeup.ts";

export type { Lease } from "./lease.ts";

export type LiveState = {
  state: string | null;
  draft: boolean | null;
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
  maxAttempts: number;
  // "publishing": resume from `plan`; the Run was already reviewed.
  state: "running" | "publishing";
  plan: unknown;
  headSha: string | null;
  baseSha: string | null;
};

export type RunEndState =
  | "completed"
  | "skipped"
  | "failed"
  | "budget_exceeded"
  | "cancelled"
  | "superseded";

export type RunOutcome =
  | {
      state: RunEndState;
      stopReason?: RunStopReason;
      error?: string;
      /** A request the model endpoint rejected: no retry, or only on the fallback model. */
      retry?: "never" | "fallback";
      /** Set when execution already updated the Status Comment for this outcome. */
      statusWritten?: boolean;
    }
  // A transient Forge error (5xx, 429) after startPublishing succeeded.
  | { state: "publish_retry"; error: string; retryAfterMs?: number };

export type RunControl = {
  // Aborts when the lease is lost, cancellation was requested or the worker
  // shuts down: stop the runner and return.
  signal: AbortSignal;
  // Moves the Run to publishing and stores the plan that `stage` returns,
  // with whatever `stage` writes, in one transaction. Undefined once the lease
  // is lost or cancellation was requested: the Run must not publish anything.
  startPublishing<P>(
    stage: (tx: postgres.TransactionSql) => Promise<P>,
  ): Promise<P | undefined>;
};

export type RunExecution = (
  run: ClaimedRun,
  lease: Lease,
  control: RunControl,
) => Promise<RunOutcome>;

export type WorkerTiming = LeaseTiming & { pollMs: number };

export const defaultWorkerTiming: WorkerTiming = {
  leaseMs: 60_000,
  heartbeatMs: 15_000,
  marginMs: 20_000,
  pollMs: 5_000,
};

export type RunNotice = {
  runId: number;
  changeRequestId: number;
  state: "retry_wait" | "failed" | "skipped";
  failure?: {
    error: string;
    attempt: number;
    maxAttempts: number;
    permanent?: boolean;
  };
};

export type WorkerDeps = {
  sql: Sql;
  owner: string;
  readLiveState: LiveStateReader;
  execute: RunExecution;
  // Runs `cleanup` Runs, which skip rules, budgets and caps never stop.
  cleanup?: RunExecution;
  timing?: WorkerTiming;
  // Called by the lease holder before it releases the lease.
  onRunNotice?: (notice: RunNotice) => Promise<void>;
  // Runs on stop once the active Run is settled; the Note worker hands back
  // its held claim here.
  onShutdown?: () => Promise<void>;
};

export const completeRun: RunExecution = async () => ({ state: "completed" });

// Reads the stored row, for tests that run without a Forge.
export function rowLiveState(sql: Sql): LiveStateReader {
  return async (changeRequest) => {
    const [row] = await sql<
      { state: string | null; draft: boolean | null; headSha: string | null }[]
    >`
      select state, draft, head_sha as "headSha"
      from change_request where id = ${changeRequest.id}`;
    return row
      ? { ok: true, value: { ...row, baseSha: null } }
      : { ok: false, error: `change request ${changeRequest.id} not found` };
  };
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

/** A `pause` may have committed after the claim. */
async function isPaused(sql: Sql, claim: Claim) {
  const [row] = await sql<{ paused: boolean }[]>`
    select paused from change_request where id = ${claim.run.changeRequestId}`;
  return row?.paused ?? claim.changeRequest.paused;
}

async function sendNotice(deps: WorkerDeps, notice: RunNotice) {
  try {
    await deps.onRunNotice?.(notice);
  } catch (error) {
    console.error(`run notice: ${(error as Error).message}`);
  }
}

async function notify(deps: WorkerDeps, settled: Settled) {
  if (settled.state !== "retry_wait" && settled.state !== "failed") return;
  await sendNotice(deps, {
    runId: settled.runId,
    changeRequestId: settled.key.changeRequestId,
    state: settled.state,
  });
}

async function settleReaped(deps: WorkerDeps, reaped: Settled) {
  await notify(deps, reaped);
  await release(deps.sql, reaped.key);
}

async function endRun(deps: WorkerDeps, claim: Claim, ending: Ending) {
  const settledState = await deps.sql.begin(async (tx) => {
    const [row] = await tx<SettlingRun[]>`
      select r.state, r.attempt, r.max_attempts as "maxAttempts",
             r.publish_attempts as "publishAttempts",
             r.max_publish_attempts as "maxPublishAttempts",
             r.cancel_requested_at is not null as "cancelRequested"
      from run r join change_request cr on cr.id = r.change_request_id
      where r.id = ${claim.run.id} and cr.lease_owner = ${claim.key.owner}
        and cr.lease_epoch = ${claim.key.epoch}
      for update`;
    if (!row) return undefined;
    const next = afterEnding(row, ending);
    await applyTransition(tx, claim.run.id, next, {
      stopReason: "stopReason" in ending ? ending.stopReason : undefined,
      error: "error" in ending ? ending.error : undefined,
      headSha: claim.run.headSha,
      baseSha: claim.run.baseSha,
    });
    const statusWritten =
      ending.state === "failed" &&
      "statusWritten" in ending &&
      ending.statusWritten === true;
    const noticeState =
      ending.state !== "shutdown" &&
      !statusWritten &&
      (next.state === "retry_wait" || next.state === "failed")
        ? next.state
        : undefined;
    if (noticeState === undefined) await releaseLease(tx, claim.key);
    return noticeState;
  });
  if (settledState === undefined) return;
  const error = "error" in ending ? ending.error : undefined;
  await sendNotice(deps, {
    runId: claim.run.id,
    changeRequestId: claim.key.changeRequestId,
    state: settledState,
    ...(error !== undefined
      ? {
          failure: {
            error,
            attempt: claim.run.attempt,
            maxAttempts: claim.run.maxAttempts,
            permanent: settledState === "failed",
          },
        }
      : {}),
  });
  await release(deps.sql, claim.key);
}

type ActiveRun = {
  claim: Claim;
  stop: AbortController;
  signal: AbortSignal;
  shuttingDown: boolean;
  moving: Promise<unknown> | undefined;
};

function runControl(sql: Sql, active: ActiveRun): RunControl {
  const { claim } = active;
  async function move<P>(stage: (tx: postgres.TransactionSql) => Promise<P>) {
    const staged = await sql.begin(async (tx) => {
      const [moved] = await tx`
        update run set state = 'publishing', publish_attempts = 1
        from change_request cr
        where run.id = ${claim.run.id} and cr.id = run.change_request_id
          and run.state = 'running' and run.cancel_requested_at is null
          and cr.lease_owner = ${claim.key.owner}
          and cr.lease_epoch = ${claim.key.epoch} and cr.lease_expires_at > now()
        returning run.id`;
      if (!moved) return undefined;
      const plan = await stage(tx);
      await tx`update run set plan = ${tx.json(plan as never)} where id = ${claim.run.id}`;
      return { plan };
    });
    if (staged) claim.run.state = "publishing";
    return staged?.plan;
  }
  return {
    signal: active.signal,
    startPublishing(stage) {
      if (active.shuttingDown || active.signal.aborted)
        return Promise.resolve(undefined);
      const moving = move(stage);
      active.moving = moving;
      return moving;
    },
  };
}

async function execute(deps: WorkerDeps, active: ActiveRun, lease: Lease) {
  const body =
    active.claim.run.kind === "cleanup"
      ? (deps.cleanup ?? completeRun)
      : deps.execute;
  try {
    return await body(active.claim.run, lease, runControl(deps.sql, active));
  } catch (error) {
    return { state: "failed", error: (error as Error).message } as const;
  }
}

async function checkCancellation(sql: Sql, active: ActiveRun) {
  if (active.claim.run.state !== "running" || active.stop.signal.aborted)
    return;
  try {
    const [row] = await sql<{ cancelRequested: boolean }[]>`
      select cancel_requested_at is not null as "cancelRequested"
      from run where id = ${active.claim.run.id}`;
    if (row?.cancelRequested && active.claim.run.state === "running")
      active.stop.abort("cancelled");
  } catch {
    // The next poll or notification tries again.
  }
}

async function shutDown(active: ActiveRun) {
  active.shuttingDown = true;
  // The execution handles a failed transaction, which leaves the Run running.
  await active.moving?.catch(() => {});
  if (active.claim.run.state === "running") active.stop.abort("shutdown");
}

async function processClaim(
  deps: WorkerDeps,
  timing: WorkerTiming,
  active: ActiveRun,
  lease: Lease,
) {
  const { claim } = active;
  const lost = () => lease.signal.aborted;
  const shutdown = () => active.stop.signal.reason === "shutdown";
  if (claim.run.state === "publishing") {
    const ending = await execute(deps, active, lease);
    if (!lost()) await endRun(deps, claim, ending);
    return;
  }
  if (shutdown()) return endRun(deps, claim, { state: "shutdown" });
  const live = await deps.readLiveState(claim.changeRequest, active.signal);
  if (lost()) return;
  if (shutdown()) return endRun(deps, claim, { state: "shutdown" });
  if (!live.ok) {
    await endRun(deps, claim, { state: "failed", error: live.error });
    return;
  }
  claim.run.headSha = live.value.headSha;
  claim.run.baseSha = live.value.baseSha;
  claim.changeRequest.paused = await isPaused(deps.sql, claim);
  const skipped = skipReason(claim, live.value);
  if (skipped === "authorised_head_moved")
    await sendNotice(deps, {
      runId: claim.run.id,
      changeRequestId: claim.run.changeRequestId,
      state: "skipped",
    });
  if (skipped) {
    await endRun(deps, claim, { state: "skipped", stopReason: skipped });
    return;
  }
  const poll = setInterval(
    () => checkCancellation(deps.sql, active),
    timing.pollMs,
  );
  try {
    const ending = await execute(deps, active, lease);
    if (lost()) return;
    const released = shutdown() && claim.run.state === "running";
    await endRun(deps, claim, released ? { state: "shutdown" } : ending);
  } finally {
    clearInterval(poll);
  }
}

export function startWorker(deps: WorkerDeps) {
  const timing = deps.timing ?? defaultWorkerTiming;
  let stopped = false;
  const wakeup = createWakeup(timing.pollMs);
  let active: ActiveRun | undefined;
  const listening = deps.sql.listen(runChannel, (changeRequestId) => {
    if (active && String(active.claim.key.changeRequestId) === changeRequestId)
      void checkCancellation(deps.sql, active);
    wakeup.notify();
  });

  async function run(claim: Claim) {
    const held = holdLease(deps.sql, claim.key, timing, claim.claimedAt);
    const stop = new AbortController();
    active = {
      claim,
      stop,
      signal: AbortSignal.any([held.lease.signal, stop.signal]),
      shuttingDown: false,
      moving: undefined,
    };
    try {
      if (stopped) await shutDown(active);
      await processClaim(deps, timing, active, held.lease);
    } finally {
      active = undefined;
      held.stop();
    }
  }

  const loop = (async () => {
    await listening;
    while (!stopped) {
      let claimed: Awaited<ReturnType<typeof claimNext>>;
      wakeup.reset();
      try {
        claimed = await claimNext(deps.sql, deps.owner, timing.leaseMs);
        if (claimed?.kind === "reaped")
          await settleReaped(deps, claimed.reaped);
        if (claimed?.kind === "run") await run(claimed.claim);
      } catch (error) {
        console.error(`worker: ${(error as Error).message}`);
      }
      if (!claimed && !stopped) await wakeup.wait();
    }
  })();

  return {
    // Stops claiming, lets a publishing Run finish and releases any other
    // active Run to retry_wait without using an attempt.
    async stop() {
      stopped = true;
      wakeup.notify();
      if (active) await shutDown(active);
      await loop;
      await deps.onShutdown?.();
      await (await listening).unlisten();
    },
  };
}
