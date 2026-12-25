import type { Sql } from "../db/client.ts";

/** What a model call was made for (GLOSSARY: Purpose). */
export type Purpose = "review" | "walkthrough" | "reply";

/**
 * The Purpose of a `model_call` row from its role and its Run's kind, or
 * `unknown` for a summary-or-review call of an old row whose role was
 * overwritten by `fallback` (`docs/data-model.md`), in SQL over a `model_call`
 * alias and a `run` alias.
 */
export const purposeSql = (sql: Sql, call: string, run: string) => sql`
  case when ${sql(call)}.role = 'review' then 'review'
    when ${sql(run)}.kind = 'reply' then 'reply'
    when ${sql(call)}.role = 'summary' then 'walkthrough'
    else 'unknown' end`;
