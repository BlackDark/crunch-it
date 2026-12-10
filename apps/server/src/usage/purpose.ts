import type { Sql } from "../db/client.ts";

/** What a model call was made for (GLOSSARY: Purpose). */
export const purposes = ["review", "walkthrough", "reply"] as const;
export type Purpose = (typeof purposes)[number];

/**
 * The Purpose of a `model_call` row from its role and its Run's kind, or
 * `unknown` for a summary-or-review call of an old row whose role was
 * overwritten by `fallback` (`docs/data-model.md`).
 */
export function purposeOf(role: string, runKind: string): Purpose | "unknown" {
  if (role === "review") return "review";
  if (runKind === "reply") return "reply";
  return role === "summary" ? "walkthrough" : "unknown";
}

/** {@link purposeOf} in SQL, over a `model_call` alias and a `run` alias. */
export const purposeSql = (sql: Sql, call: string, run: string) => sql`
  case when ${sql(call)}.role = 'review' then 'review'
    when ${sql(run)}.kind = 'reply' then 'reply'
    when ${sql(call)}.role = 'summary' then 'walkthrough'
    else 'unknown' end`;
