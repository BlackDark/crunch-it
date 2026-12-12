import { m } from "../paraglide/messages.js";
import { compact, count } from "./format.ts";

const pick = (labels: Record<string, () => string>, key: string | null) =>
  (key !== null && labels[key]?.()) || (key ?? "");

const runKindLabels: Record<string, () => string> = {
  review: m.kind_review,
  full_review: m.kind_full_review,
  reply: m.kind_reply,
  cleanup: m.kind_cleanup,
};

export const runKindLabel = (kind: string) => pick(runKindLabels, kind);

const runStateLabels: Record<string, () => string> = {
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
};

export const runStateLabel = (state: string) => pick(runStateLabels, state);

const changeRequestStateLabels: Record<string, () => string> = {
  opened: m.cr_state_opened,
  merged: m.cr_state_merged,
  closed: m.cr_state_closed,
  locked: m.cr_state_locked,
  unknown: m.cr_state_unknown,
};

/** A null state is a Change Request only comments were received for. */
export const changeRequestStateLabel = (state: string | null) =>
  pick(changeRequestStateLabels, state) || m.cr_state_unknown();

const triggerLabels: Record<string, () => string> = {
  question: m.trigger_question,
  thread_reply: m.trigger_thread_reply,
  command: m.trigger_command,
};

export const triggerLabel = (kind: string) => pick(triggerLabels, kind);

const stopReasonLabels: Record<string, () => string> = {
  draft: m.stop_draft,
  paused: m.stop_paused,
  fork: m.stop_fork,
  authorised_head_moved: m.stop_authorised_head_moved,
  ignored_author: m.stop_ignored_author,
  ignored_label: m.stop_ignored_label,
  low_role_author: m.stop_low_role_author,
  size_cap: m.stop_size_cap,
  diff_too_large: m.stop_diff_too_large,
  daily_cap: m.stop_daily_cap,
  monthly_cap: m.stop_monthly_cap,
  group_daily_cap: m.stop_group_daily_cap,
  group_monthly_cap: m.stop_group_monthly_cap,
  hourly_cap: m.stop_hourly_cap,
  budget_exceeded: m.stop_budget_exceeded,
  cancelled: m.stop_cancelled,
  error: m.stop_error,
  head_not_in_merge_request: m.stop_head_not_in_merge_request,
  head_moved_before_drafts: m.stop_head_moved_before_drafts,
  head_moved_before_bulk_publish: m.stop_head_moved_before_bulk_publish,
};

export const knownStopReasons = Object.keys(stopReasonLabels);

/** Why a Run stopped, in words; an unknown code as it is. */
export const stopReasonLabel = (reason: string) =>
  pick(stopReasonLabels, reason);

/**
 * The stop reason beside a Run's state, or undefined where it only repeats
 * the state: a Run that failed with an error, or one over its budget.
 */
export const stopReasonNote = (state: string, reason: string | null) =>
  reason === null ||
  reason === state ||
  (state === "failed" && reason === "error")
    ? undefined
    : stopReasonLabel(reason);

const stopReasonWhys: Record<string, () => string> = {
  draft: m.why_draft,
  paused: m.why_paused,
  fork: m.why_fork,
  authorised_head_moved: m.why_authorised_head_moved,
  ignored_author: m.why_ignored_author,
  ignored_label: m.why_ignored_label,
  low_role_author: m.why_low_role_author,
  size_cap: m.why_size_cap,
  diff_too_large: m.why_diff_too_large,
  daily_cap: m.why_daily_cap,
  monthly_cap: m.why_monthly_cap,
  group_daily_cap: m.why_group_daily_cap,
  group_monthly_cap: m.why_group_monthly_cap,
  hourly_cap: m.why_hourly_cap,
  budget_exceeded: m.why_budget_exceeded,
  head_not_in_merge_request: m.why_head_not_in_merge_request,
  head_moved_before_drafts: m.why_head_moved_before_drafts,
  head_moved_before_bulk_publish: m.why_head_moved_before_bulk_publish,
};

/** Why a Run stopped, in a sentence; undefined for a reason the state says. */
export const stopReasonWhy = (reason: string | null): string | undefined =>
  reason === null ? undefined : stopReasonWhys[reason]?.();

/** Stop reasons of the spend caps a Project page lists with their spend. */
export const spendCapStopReasons = new Set([
  "daily_cap",
  "monthly_cap",
  "group_daily_cap",
  "group_monthly_cap",
]);

const severityLabels: Record<string, () => string> = {
  critical: m.severity_critical,
  high: m.severity_high,
  medium: m.severity_medium,
  low: m.severity_low,
  nit: m.severity_nit,
};

export const severityLabel = (severity: string) =>
  pick(severityLabels, severity);

/** "!12 Fix totals", or "!12 Untitled" without a stored title. */
export const changeRequestName = (cr: { iid: number; title: string | null }) =>
  `!${cr.iid} ${cr.title || m.untitled()}`;

/**
 * Why a Run waits, in words. A Run that already started waits for a worker
 * to carry on, not to begin.
 */
export const waitingReasonLabel = (run: {
  reason: string;
  state: string;
  blockedBy: number | null;
}) =>
  pick(
    {
      worker:
        run.state === "running" || run.state === "publishing"
          ? m.reason_worker_resume
          : m.reason_worker,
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
