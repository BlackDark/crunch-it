import type { Sql } from "../db/client.ts";

/** Runs that need a person: they failed, hit their budget or a cap refused them. */
const attentionStates = ["failed", "budget_exceeded"] as const;
const attentionStopReasons = [
  "daily_cap",
  "monthly_cap",
  "group_daily_cap",
  "group_monthly_cap",
  "hourly_cap",
] as const;
/** How far back the Overview looks for them. */
export const attentionDays = 7;

/** Never null: a Run with no stop reason reads as false, not unknown. */
export const needsAttention = (sql: Sql) =>
  sql`(r.state in ${sql(attentionStates)} or coalesce(r.stop_reason in ${sql(attentionStopReasons)}, false))`;
