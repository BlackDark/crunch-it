import type { Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import type { ForgeContext } from "./forge-context.ts";

/**
 * Compares the reviewer state this service set last with GitLab's, which can
 * quietly turn `requested_changes` into `reviewed` (for example for a Bot User
 * below Developer). The Run sets its own state again when it publishes.
 */
export async function reviewerStateNotice(
  sql: Sql,
  context: ForgeContext,
  changeRequestId: number,
): Promise<Result<string | undefined>> {
  const [row] = await sql<{ state: string | null }[]>`
    select reviewer_state as state from change_request
    where id = ${changeRequestId}`;
  const set = row?.state ?? null;
  if (set !== "requested_changes") return { ok: true, value: undefined };
  const reviewers = await context.forge.reviewers(
    context.projectId,
    context.iid,
  );
  if (!reviewers.ok)
    return { ok: false, error: `reading reviewers: ${reviewers.error}` };
  const current = reviewers.value.find(
    (r) => r.user.id === context.botUserId,
  )?.state;
  if (current === set) return { ok: true, value: undefined };
  return {
    ok: true,
    value: `GitLab shows the Bot User's reviewer state as \`${current ?? "none"}\`, not the \`${set}\` this service set last.`,
  };
}
