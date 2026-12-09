/** Every `run.stop_reason` the service writes; a Run may also have none. */
export const runStopReasons = [
  "draft",
  "paused",
  "fork",
  "authorised_head_moved",
  "ignored_author",
  "ignored_label",
  "low_role_author",
  "size_cap",
  "diff_too_large",
  "daily_cap",
  "monthly_cap",
  "group_daily_cap",
  "group_monthly_cap",
  "hourly_cap",
  "budget_exceeded",
  "cancelled",
  "error",
] as const;
export type RunStopReason = (typeof runStopReasons)[number];
