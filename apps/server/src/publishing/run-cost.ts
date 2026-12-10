import type { Sql } from "../db/client.ts";
import { type Purpose, purposeSql } from "../usage/purpose.ts";

export type Tokens = {
  input: number;
  output: number;
  cached: number;
  cacheWrite: number;
};

export type CallLine = Tokens & {
  purpose: Purpose | "unknown";
  /** The fallback model answered, on the Run's last attempt. */
  fallback: boolean;
  model: string;
  /** Null when the model has no price. */
  cost: number | null;
};

export type Totals = Tokens & {
  calls: number;
  cost: number;
  /** Some call had no price, so `cost` is a lower bound. */
  unpriced: boolean;
};

export type RunCost = {
  calls: CallLine[];
  run: Totals;
  changeRequest: Totals;
};

const totalsColumns = (sql: Sql) => sql`
  count(*)::int as calls,
  coalesce(sum(input_tokens), 0)::int as input,
  coalesce(sum(output_tokens), 0)::int as output,
  coalesce(sum(cached_tokens), 0)::int as cached,
  coalesce(sum(cache_write_tokens), 0)::int as "cacheWrite",
  coalesce(sum(cost), 0)::float8 as cost,
  coalesce(bool_or(cost is null), false) as unpriced`;

export async function runCost(
  sql: Sql,
  run: { id: number; changeRequestId: number },
): Promise<RunCost> {
  const calls = await sql<CallLine[]>`
    select ${purposeSql(sql, "m", "r")} as purpose,
      m.fallback or m.role = 'fallback' as fallback, m.model,
      m.input_tokens as input, m.output_tokens as output,
      m.cached_tokens as cached, m.cache_write_tokens as "cacheWrite",
      m.cost::float8 as cost
    from model_call m join run r on r.id = m.run_id
    where m.run_id = ${run.id} order by m.id`;
  const [changeRequest] = await sql<Totals[]>`
    select ${totalsColumns(sql)}
    from model_call m join run r on r.id = m.run_id
    where r.change_request_id = ${run.changeRequestId}`;
  if (!changeRequest) throw new Error("aggregate without a row");
  return { calls: [...calls], run: total(calls), changeRequest };
}

function total(calls: CallLine[]): Totals {
  return {
    calls: calls.length,
    input: calls.reduce((sum, call) => sum + call.input, 0),
    output: calls.reduce((sum, call) => sum + call.output, 0),
    cached: calls.reduce((sum, call) => sum + call.cached, 0),
    cacheWrite: calls.reduce((sum, call) => sum + call.cacheWrite, 0),
    cost: calls.reduce((sum, call) => sum + (call.cost ?? 0), 0),
    unpriced: calls.some((call) => call.cost === null),
  };
}

export async function runTotals(
  sql: Sql,
  runIds: number[],
): Promise<Map<number, Totals>> {
  const rows = await sql<(Totals & { runId: string })[]>`
    select run_id as "runId", ${totalsColumns(sql)}
    from model_call where run_id = any(${runIds}) group by run_id`;
  return new Map(rows.map(({ runId, ...totals }) => [Number(runId), totals]));
}
