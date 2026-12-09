import type postgres from "postgres";
import type { Scheduler } from "../ingress/webhook-route.ts";

export const runChannel = "crunch_it_run";

export type RunKind = "review" | "full_review" | "reply" | "cleanup";
export type CoalescingWindow = "push" | "reply" | "command";
export type Overrides = Record<string, string>;

export type SchedulerTiming = {
  windowMs: Record<CoalescingWindow, number>;
  maxWaitMs: number;
};

export const defaultSchedulerTiming: SchedulerTiming = {
  windowMs: { push: 60_000, reply: 10_000, command: 0 },
  maxWaitMs: 10 * 60_000,
};

export type RunRequest = {
  changeRequestId: number;
  kind: RunKind;
  window: CoalescingWindow;
  explicit: boolean;
  overrides?: Overrides;
  authorisedHeadSha?: string | null;
};

export type RunScheduler = Scheduler & {
  /** Returns the queued Run's id. */
  scheduleRun(
    tx: postgres.TransactionSql,
    request: RunRequest,
  ): Promise<number>;
};

type InheritedRun = {
  kind: RunKind;
  explicit: boolean;
  overrides: Overrides;
};

// A newer review Run takes over what a cancelled or superseded one was asked
// for, so a push never downgrades an explicit full review. Runs authorised for
// one head never pass this on and never receive it.
async function inherit(
  tx: postgres.TransactionSql,
  changeRequestId: number,
  from: InheritedRun[],
) {
  for (const run of from) {
    await tx`
      update run set
        kind = case when ${run.kind} = 'full_review' then 'full_review' else kind end,
        explicit = explicit or ${run.explicit},
        overrides = ${tx.json(run.overrides)} || overrides
      where change_request_id = ${changeRequestId} and kind_class = 'review'
        and state = 'queued' and authorised_head_sha is null`;
  }
}

async function supersedeRetries(
  tx: postgres.TransactionSql,
  request: RunRequest,
) {
  const incomingAuthorised = request.authorisedHeadSha ?? null;
  const superseded = await tx<(InheritedRun & { inherits: boolean })[]>`
    update run set state = 'superseded', finished_at = now()
    where change_request_id = ${request.changeRequestId}
      and kind_class = 'review' and state = 'retry_wait'
      and (authorised_head_sha is null or ${incomingAuthorised}::text is not null)
    returning kind, explicit, overrides,
      authorised_head_sha is null as "inherits"`;
  if (incomingAuthorised !== null) return;
  await inherit(
    tx,
    request.changeRequestId,
    superseded.filter((run) => run.inherits),
  );
}

async function cancelRunningReviews(
  tx: postgres.TransactionSql,
  changeRequestId: number,
) {
  return tx<InheritedRun[]>`
    update run set cancel_requested_at = now()
    where change_request_id = ${changeRequestId} and kind_class = 'review'
      and state = 'running' and cancel_requested_at is null
      and authorised_head_sha is null
    returning kind, explicit, overrides`;
}

async function stopRunsForCleanup(
  tx: postgres.TransactionSql,
  changeRequestId: number,
) {
  await tx`
    update run set state = 'cancelled', finished_at = now()
    where change_request_id = ${changeRequestId}
      and state in ('queued', 'retry_wait') and kind <> 'cleanup'`;
  await tx`
    update run set cancel_requested_at = now()
    where change_request_id = ${changeRequestId} and state = 'running'
      and kind <> 'cleanup' and cancel_requested_at is null`;
}

async function cancelQueuedCleanup(
  tx: postgres.TransactionSql,
  changeRequestId: number,
) {
  await tx`
    update run set state = 'cancelled', finished_at = now()
    where change_request_id = ${changeRequestId}
      and kind = 'cleanup' and state = 'queued'`;
}

export function createScheduler(
  timing: SchedulerTiming = defaultSchedulerTiming,
): RunScheduler {
  async function scheduleRun(tx: postgres.TransactionSql, request: RunRequest) {
    const windowMs = timing.windowMs[request.window];
    const authorised = request.authorisedHeadSha ?? null;
    // A Run authorised for one head (forks, low-role authors) never merges with
    // another request: an unauthorised push must not touch it, and an
    // authorised command replaces whatever was queued instead of inheriting it.
    const [upserted] = await tx<{ id: string }[]>`
      insert into run
        (change_request_id, project_path, kind, explicit, overrides, authorised_head_sha, not_before, max_wait_at)
      select cr.id, p.path, ${request.kind}, ${request.explicit},
             ${tx.json(request.overrides ?? {})}, ${authorised},
             now() + ${windowMs}::int * interval '1 millisecond',
             now() + ${timing.maxWaitMs}::int * interval '1 millisecond'
      from change_request cr join project p on p.id = cr.project_id
      where cr.id = ${request.changeRequestId}
      on conflict (change_request_id, kind_class) where state = 'queued' do update set
        kind = case
          when excluded.authorised_head_sha is not null then excluded.kind
          when run.kind = 'full_review' then run.kind
          else excluded.kind end,
        explicit = case
          when excluded.authorised_head_sha is not null then excluded.explicit
          else run.explicit or excluded.explicit end,
        overrides = case
          when excluded.authorised_head_sha is not null then excluded.overrides
          else run.overrides || excluded.overrides end,
        authorised_head_sha = excluded.authorised_head_sha,
        not_before = case
          when ${windowMs}::int = 0 or run.not_before <= now()
            then least(run.not_before, excluded.not_before)
          else least(excluded.not_before, run.max_wait_at) end
      where run.authorised_head_sha is null or excluded.authorised_head_sha is not null
      returning id`;
    const [queued] = upserted
      ? [upserted]
      : await tx<{ id: string }[]>`
          select id from run
          where change_request_id = ${request.changeRequestId} and state = 'queued'
            and kind_class = (case when ${request.kind} in ('review', 'full_review')
              then 'review' else ${request.kind} end)`;
    if (request.kind === "review" || request.kind === "full_review")
      await supersedeRetries(tx, request);
    await tx`select pg_notify(${runChannel}, ${String(request.changeRequestId)})`;
    return Number(queued?.id);
  }

  return {
    scheduleRun,
    async mergeRequestEventStored(tx, event) {
      const { changeRequestId } = event;
      if (event.trigger === "cleanup") {
        await stopRunsForCleanup(tx, changeRequestId);
        await scheduleRun(tx, {
          changeRequestId,
          kind: "cleanup",
          window: "command",
          explicit: false,
        });
        return;
      }
      if (event.trigger === "reopen")
        await cancelQueuedCleanup(tx, changeRequestId);
      const cancelled = await cancelRunningReviews(tx, changeRequestId);
      await scheduleRun(tx, {
        changeRequestId,
        kind: "review",
        window: "push",
        explicit: false,
      });
      await inherit(tx, changeRequestId, cancelled);
    },
  };
}
