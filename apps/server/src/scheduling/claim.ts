import type postgres from "postgres";
import type { Sql } from "../db/client.ts";
import { type Overrides, type RunKind, runChannel } from "./scheduler.ts";
import type { RunStopReason } from "./stop-reasons.ts";
import {
  afterFailure,
  isTerminal,
  type RunState,
  resumePublishing,
  type SettlingRun,
  type Transition,
} from "./transitions.ts";
import type { ChangeRequestRef, ClaimedRun } from "./worker.ts";

export type LeaseKey = {
  changeRequestId: number;
  owner: string;
  epoch: number;
};

export type Claim = {
  run: ClaimedRun;
  changeRequest: ChangeRequestRef & { isFork: boolean; paused: boolean };
  key: LeaseKey;
  claimedAt: number;
};

export type Settled = { key: LeaseKey; runId: number; state: RunState };

export type Claimed =
  | { kind: "run"; claim: Claim }
  | { kind: "reaped"; reaped: Settled };

type Candidate = SettlingRun & {
  id: string;
  changeRequestId: string;
  kind: RunKind;
  explicit: boolean;
  overrides: Overrides;
  authorisedHeadSha: string | null;
  projectId: string;
  iid: string;
  isFork: boolean | null;
  paused: boolean;
  plan: unknown;
  headSha: string | null;
  baseSha: string | null;
};

export type RunFields = {
  stopReason?: RunStopReason | null;
  error?: string | null;
  headSha?: string | null;
  baseSha?: string | null;
};

export async function applyTransition(
  tx: postgres.TransactionSql,
  runId: number,
  next: Transition,
  fields: RunFields = {},
) {
  await tx`
    update run set
      state = ${next.state}, attempt = ${next.attempt},
      publish_attempts = ${next.publishAttempts},
      not_before = case when ${next.delayMs}::int is null then not_before
        else now() + ${next.delayMs}::int * interval '1 millisecond' end,
      stop_reason = coalesce(${fields.stopReason ?? null}, stop_reason),
      error = coalesce(${fields.error ?? null}, error),
      head_sha = coalesce(${fields.headSha ?? null}, head_sha),
      base_sha = coalesce(${fields.baseSha ?? null}, base_sha),
      finished_at = ${isTerminal(next.state) ? tx`now()` : null}
    where id = ${runId}`;
}

export async function releaseLease(
  tx: postgres.TransactionSql,
  key: LeaseKey,
): Promise<boolean> {
  const [released] = await tx`
    update change_request set
      lease_owner = null, lease_expires_at = null, lease_heartbeat_at = null
    where id = ${key.changeRequestId}
      and lease_owner = ${key.owner} and lease_epoch = ${key.epoch}
    returning id`;
  if (!released) return false;
  await tx`select pg_notify(${runChannel}, ${String(key.changeRequestId)})`;
  return true;
}

export function release(sql: Sql, key: LeaseKey) {
  return sql.begin((tx) => releaseLease(tx, key));
}

// The reaper lives here, so the replica holding the lease is the only one
// that settles a Run whose owner died, and a queued Run of the same change
// request never starts before that.
export async function claimNext(
  sql: Sql,
  owner: string,
  leaseMs: number,
): Promise<Claimed | undefined> {
  const claimedAt = Date.now();
  return sql.begin(async (tx) => {
    const [candidate] = await tx<Candidate[]>`
      select r.id, r.change_request_id as "changeRequestId", r.kind, r.explicit,
             r.overrides, r.authorised_head_sha as "authorisedHeadSha",
             r.state, r.attempt, r.max_attempts as "maxAttempts",
             r.publish_attempts as "publishAttempts",
             r.max_publish_attempts as "maxPublishAttempts",
             r.cancel_requested_at is not null as "cancelRequested",
             r.plan, r.head_sha as "headSha", r.base_sha as "baseSha",
             cr.project_id as "projectId", cr.iid, cr.is_fork as "isFork", cr.paused
      from run r join change_request cr on cr.id = r.change_request_id
      where (cr.lease_owner is null or cr.lease_expires_at <= now())
        and (r.state = 'running'
          or (r.state = 'publishing'
            and (cr.lease_owner is not null or r.not_before <= now()))
          or (r.state in ('retry_wait', 'queued') and r.not_before <= now()
            and not exists (
              select 1 from run other
              where other.change_request_id = r.change_request_id
                and other.id <> r.id
                and (other.state in ('running', 'publishing')
                  or (r.state = 'queued' and other.state = 'retry_wait')))))
      order by case
                 when r.state = 'publishing' and cr.lease_owner is not null then 0
                 when r.state = 'running' then 1
                 when r.state = 'publishing' then 2
                 when r.state = 'retry_wait' then 3
                 else 4 end,
               r.not_before, r.id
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
    const runId = Number(candidate.id);
    const changeRequestId = Number(candidate.changeRequestId);
    const key = { changeRequestId, owner, epoch: Number(lease.epoch) };

    if (candidate.state === "running") {
      const next = afterFailure(candidate);
      await applyTransition(tx, runId, next, { error: "lease expired" });
      return { kind: "reaped", reaped: { key, runId, state: next.state } };
    }

    const resuming = candidate.state === "publishing";
    if (resuming) {
      const next = resumePublishing(candidate);
      await applyTransition(
        tx,
        runId,
        next,
        next.state === "failed" ? { error: "publish attempts used up" } : {},
      );
      if (next.state === "failed")
        return { kind: "reaped", reaped: { key, runId, state: next.state } };
    } else {
      await tx`
        update run set state = 'running', started_at = now()
        where id = ${runId}`;
    }
    return {
      kind: "run",
      claim: {
        run: {
          id: runId,
          changeRequestId,
          kind: candidate.kind,
          explicit: candidate.explicit,
          overrides: candidate.overrides,
          authorisedHeadSha: candidate.authorisedHeadSha,
          attempt: candidate.attempt,
          maxAttempts: candidate.maxAttempts,
          state: resuming ? "publishing" : "running",
          plan: resuming ? candidate.plan : null,
          headSha: resuming ? candidate.headSha : null,
          baseSha: resuming ? candidate.baseSha : null,
        },
        changeRequest: {
          id: changeRequestId,
          projectId: Number(candidate.projectId),
          iid: Number(candidate.iid),
          isFork: candidate.isFork === true,
          paused: candidate.paused,
        },
        key,
        claimedAt,
      },
    };
  });
}
