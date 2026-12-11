import { m } from "../paraglide/messages.js";
import { compact, count } from "./format.ts";

const pick = (labels: Record<string, () => string>, key: string | null) =>
  (key !== null && labels[key]?.()) || (key ?? "");

export const runKindLabel = (kind: string) =>
  pick(
    {
      review: m.kind_review,
      full_review: m.kind_full_review,
      reply: m.kind_reply,
      cleanup: m.kind_cleanup,
    },
    kind,
  );

export const runStateLabel = (state: string) =>
  pick(
    {
      queued: m.run_state_queued,
      retry_wait: m.run_state_retry_wait,
      running: m.run_state_running,
      publishing: m.run_state_publishing,
      completed: m.run_state_completed,
      skipped: m.run_state_skipped,
      cancelled: m.run_state_cancelled,
      superseded: m.run_state_superseded,
      failed: m.run_state_failed,
      budget_exceeded: m.run_state_budget_exceeded,
    },
    state,
  );

/** A null state is a Change Request only comments were received for. */
export const changeRequestStateLabel = (state: string | null) =>
  pick(
    {
      opened: m.cr_state_opened,
      merged: m.cr_state_merged,
      closed: m.cr_state_closed,
      locked: m.cr_state_locked,
    },
    state,
  ) || m.cr_state_unknown();

export const triggerLabel = (kind: string) =>
  pick(
    {
      question: m.trigger_question,
      thread_reply: m.trigger_thread_reply,
      command: m.trigger_command,
    },
    kind,
  );

/** Stop reasons are codes the docs list; shown as words. */
export const stopReasonLabel = (reason: string) => reason.replaceAll("_", " ");

/** "!12 Fix totals", or "!12 Untitled" without a stored title. */
export const changeRequestName = (cr: { iid: number; title: string | null }) =>
  `!${cr.iid} ${cr.title || m.untitled()}`;

/** Why a Run waits, in words. */
export const waitingReasonLabel = (run: {
  reason: string;
  blockedBy: number | null;
}) =>
  pick(
    {
      worker: m.reason_worker,
      worker_lost: m.reason_worker_lost,
      coalescing: m.reason_coalescing,
      retry: m.reason_retry,
      publish_wait: m.reason_publish_wait,
      blocked: () => m.reason_blocked({ id: String(run.blockedBy ?? "") }),
      leased: m.reason_leased,
    },
    run.reason,
  );

/** "1 Run", "12 Runs". */
export const runsCount = (value: number) =>
  m.count_runs({ count: value, n: count(value) });

/** "1 Finding", "12 Findings". */
export const findingsCount = (value: number) =>
  m.count_findings({ count: value, n: count(value) });

/** "1 token", "751.2K tokens". */
export const tokensCount = (value: number) =>
  m.count_tokens({ count: value, n: compact(value) });
