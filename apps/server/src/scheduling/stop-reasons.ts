import type { Sql } from "../db/client.ts";

/**
 * Which head check ended a Run `superseded`. Usage reports put their columns
 * after all others, so the earlier columns keep their places.
 */
export const supersededStopReasons = [
  "head_not_in_merge_request",
  "head_moved_before_drafts",
  "head_moved_before_bulk_publish",
] as const;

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
  ...supersededStopReasons,
] as const;
export type RunStopReason = (typeof runStopReasons)[number];

/** Skips that leave no trace on the Forge (data-model.md); every other skip shows a notice. */
export const silentSkipReasons = [
  "draft",
  "paused",
  "fork",
  "ignored_author",
  "ignored_label",
  "low_role_author",
] as const satisfies readonly RunStopReason[];

/** Over `r` (run): a Run that decided not to review and told nobody. */
export const silentSkip = (sql: Sql) =>
  sql`(r.state = 'skipped' and coalesce(r.stop_reason in ${sql(silentSkipReasons)}, false))`;
