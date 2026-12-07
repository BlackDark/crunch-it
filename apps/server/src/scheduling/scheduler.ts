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
  scheduleRun(tx: postgres.TransactionSql, request: RunRequest): Promise<void>;
};

export function createScheduler(
  timing: SchedulerTiming = defaultSchedulerTiming,
): RunScheduler {
  async function scheduleRun(tx: postgres.TransactionSql, request: RunRequest) {
    const windowMs = timing.windowMs[request.window];
    const authorised = request.authorisedHeadSha ?? null;
    // A Run authorised for one head (forks, low-role authors) never merges with
    // another request: an unauthorised push must not touch it, and an
    // authorised command replaces whatever was queued instead of inheriting it.
    await tx`
      insert into run
        (change_request_id, kind, explicit, overrides, authorised_head_sha, not_before, max_wait_at)
      values (${request.changeRequestId}, ${request.kind}, ${request.explicit},
              ${tx.json(request.overrides ?? {})}, ${authorised},
              now() + ${windowMs}::int * interval '1 millisecond',
              now() + ${timing.maxWaitMs}::int * interval '1 millisecond')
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
      where run.authorised_head_sha is null or excluded.authorised_head_sha is not null`;
    await tx`select pg_notify(${runChannel}, ${String(request.changeRequestId)})`;
  }

  return {
    scheduleRun,
    async mergeRequestEventStored(tx, event) {
      await scheduleRun(
        tx,
        event.trigger === "cleanup"
          ? {
              changeRequestId: event.changeRequestId,
              kind: "cleanup",
              window: "command",
              explicit: false,
            }
          : {
              changeRequestId: event.changeRequestId,
              kind: "review",
              window: "push",
              explicit: false,
            },
      );
    },
  };
}
