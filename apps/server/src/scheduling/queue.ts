import type postgres from "postgres";
import type { Sql } from "../db/client.ts";

type AnySql = Sql | postgres.TransactionSql;

/**
 * Whether `claimNext` may claim Run `r` of Change Request `cr` now. The Runs
 * page gives positions with the same definition, so it cannot drift from the
 * scheduler.
 */
export const claimable = (sql: AnySql) => sql`
  (cr.lease_owner is null or cr.lease_expires_at <= now())
  and (r.state = 'running'
    or (r.state = 'publishing'
      and (cr.lease_owner is not null or r.not_before <= now()))
    or (r.state in ('retry_wait', 'queued') and r.not_before <= now()
      and not exists (
        select 1 from run other
        where other.change_request_id = r.change_request_id
          and other.id <> r.id
          and (other.state in ('running', 'publishing')
            or (r.state = 'queued' and other.state = 'retry_wait')))))`;

/**
 * The order in which `claimNext` takes claimable Runs: Runs whose worker was
 * lost first (publishing, then running), then due publishing, retry_wait and
 * queued Runs, each oldest due first.
 */
export const claimOrder = (sql: AnySql) => sql`
  case
    when r.state = 'publishing' and cr.lease_owner is not null then 0
    when r.state = 'running' then 1
    when r.state = 'publishing' then 2
    when r.state = 'retry_wait' then 3
    else 4 end,
  r.not_before, r.id`;

/**
 * Queued and retry_wait Runs whose start time has come, and when the oldest
 * of them became due: the metrics gauges and the queue card on Overview.
 */
export async function dueRuns(sql: Sql, now: Date) {
  const [row] = await sql<{ due: number; oldest: Date | null }[]>`
    select count(*)::int as due, min(not_before) as oldest from run
    where state in ('queued', 'retry_wait') and not_before <= ${now}`;
  return { due: row?.due ?? 0, oldest: row?.oldest ?? null };
}
