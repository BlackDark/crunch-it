import type { Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import {
  applyTransition,
  type Claim,
  claimNext,
  type Reaped,
  release,
  releaseLease,
} from "./claim.ts";
import { holdLease, type Lease, type LeaseTiming } from "./lease.ts";
import { type Overrides, type RunKind, runChannel } from "./scheduler.ts";
import { afterEnding, type Ending, type SettlingRun } from "./transitions.ts";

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
  // "publishing": resume from `plan`; the Run was already reviewed.
  state: "running" | "publishing";
  plan: unknown;
  headSha: string | null;
  baseSha: string | null;
};

export type RunEndState =
  | "completed"
  | "failed"
  | "budget_exceeded"
  | "cancelled";

export type RunOutcome =
  | {
      state: RunEndState;
      stopReason?: string;
      error?: string;
    }
  // A transient Forge error (5xx, 429) after startPublishing succeeded.
  | { state: "publish_retry"; error: string; retryAfterMs?: number };

export type RunControl = {
  // Moves the Run to publishing and stores its plan. False once the lease is
  // lost or cancellation was requested: the Run must not publish anything.
  startPublishing(plan: unknown): Promise<boolean>;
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
  state: "retry_wait" | "failed";
};

export type WorkerDeps = {
  sql: Sql;
  owner: string;
  readLiveState: LiveStateReader;
  execute: RunExecution;
  timing?: WorkerTiming;
  // Called by the lease holder; #19 edits an existing Status Comment.
  onRunNotice?: (notice: RunNotice) => Promise<void>;
};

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

async function notify(deps: WorkerDeps, reaped: Reaped) {
  if (reaped.state !== "retry_wait" && reaped.state !== "failed") return;
  try {
    await deps.onRunNotice?.({
      runId: reaped.runId,
      changeRequestId: reaped.key.changeRequestId,
      state: reaped.state,
    });
  } catch (error) {
    console.error(`run notice: ${(error as Error).message}`);
  }
}

async function settleReaped(deps: WorkerDeps, reaped: Reaped) {
  await notify(deps, reaped);
  await release(deps.sql, reaped.key);
}

async function endRun(deps: WorkerDeps, claim: Claim, ending: Ending) {
  const settled = await deps.sql.begin(async (tx) => {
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
    if (next.state !== "retry_wait") await releaseLease(tx, claim.key);
    return next;
  });
  if (settled?.state !== "retry_wait") return;
  await notify(deps, {
    key: claim.key,
    runId: claim.run.id,
    state: settled.state,
  });
  await release(deps.sql, claim.key);
}

function runControl(sql: Sql, claim: Claim): RunControl {
  return {
    async startPublishing(plan) {
      const [moved] = await sql`
        update run set state = 'publishing', plan = ${sql.json(plan as never)},
          publish_attempts = 1
        from change_request cr
        where run.id = ${claim.run.id} and cr.id = run.change_request_id
          and run.state = 'running' and run.cancel_requested_at is null
          and cr.lease_owner = ${claim.key.owner}
          and cr.lease_epoch = ${claim.key.epoch} and cr.lease_expires_at > now()
        returning run.id`;
      if (moved) claim.run.state = "publishing";
      return moved !== undefined;
    },
  };
}

async function execute(deps: WorkerDeps, claim: Claim, lease: Lease) {
  try {
    return await deps.execute(claim.run, lease, runControl(deps.sql, claim));
  } catch (error) {
    return { state: "failed", error: (error as Error).message } as const;
  }
}

async function processClaim(
  deps: WorkerDeps,
  timing: WorkerTiming,
  claim: Claim,
) {
  const held = holdLease(deps.sql, claim.key, timing, claim.claimedAt);
  try {
    if (claim.run.state === "publishing") {
      const ending = await execute(deps, claim, held.lease);
      if (!held.lease.signal.aborted) await endRun(deps, claim, ending);
      return;
    }
    const live = await deps.readLiveState(
      claim.changeRequest,
      held.lease.signal,
    );
    if (held.lease.signal.aborted) return;
    if (!live.ok) {
      await endRun(deps, claim, { state: "failed", error: live.error });
      return;
    }
    claim.run.headSha = live.value.headSha;
    claim.run.baseSha = live.value.baseSha;
    const skipped = skipReason(claim, live.value);
    if (skipped) {
      await endRun(deps, claim, { state: "skipped", stopReason: skipped });
      return;
    }
    const ending = await execute(deps, claim, held.lease);
    if (held.lease.signal.aborted) return;
    await endRun(deps, claim, ending);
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
      let claimed: Awaited<ReturnType<typeof claimNext>>;
      try {
        claimed = await claimNext(deps.sql, deps.owner, timing.leaseMs);
        if (claimed?.kind === "reaped")
          await settleReaped(deps, claimed.reaped);
        if (claimed?.kind === "run")
          await processClaim(deps, timing, claimed.claim);
      } catch (error) {
        console.error(`worker: ${(error as Error).message}`);
      }
      if (!claimed && !stopped) await idle();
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
