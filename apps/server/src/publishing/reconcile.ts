import { findingMarker, type Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import {
  botMarkers,
  type MergeRequestTarget,
  type Thread,
} from "./publish-review.ts";

/**
 * Turns `pending` Findings with a thread `open`, retiring the dismissed
 * Finding each replaces in the same transaction, and deletes the rest.
 */
export async function recordThreads(
  sql: Sql,
  findingIds: string[],
  threads: Map<string, Thread>,
) {
  await sql.begin(async (tx) => {
    for (const id of findingIds) {
      const thread = threads.get(id);
      if (!thread) {
        await tx`delete from finding where id = ${id} and state = 'pending'`;
        continue;
      }
      const [pending] = await tx<{ replaces: string | null }[]>`
        select replaces_finding_id as replaces from finding
        where id = ${id} and state = 'pending'`;
      if (!pending) continue;
      if (pending.replaces)
        await tx`
          update finding set state = 'retired'
          where id = ${pending.replaces} and state = 'dismissed'`;
      await tx`
        update finding set state = 'open', discussion_id = ${thread.discussionId},
          note_id = ${thread.noteId}
        where id = ${id}`;
    }
  });
}

/**
 * Settles the `pending` Findings of Runs that ended without completing their
 * publish against the Bot User's discussions. If the Forge cannot be read,
 * they stay `pending` for the next Run.
 */
export async function reconcilePending(
  sql: Sql,
  target: MergeRequestTarget,
  changeRequestId: number,
): Promise<Result<void>> {
  const rows = await sql<{ id: string }[]>`
    select f.id from finding f join run r on r.id = f.first_run_id
    where f.change_request_id = ${changeRequestId} and f.state = 'pending'
      and r.state <> 'publishing'`;
  if (rows.length === 0) return { ok: true, value: undefined };
  const discussions = await target.forge.discussions(
    target.projectId,
    target.iid,
  );
  if (!discussions.ok) return discussions;
  const markers = botMarkers(discussions.value, target.botUserId);
  const ids = rows.map((row) => String(row.id));
  const threads = new Map(
    ids.flatMap((id) => {
      const thread = markers.get(findingMarker(id));
      return thread ? [[id, thread] as const] : [];
    }),
  );
  await recordThreads(sql, ids, threads);
  return { ok: true, value: undefined };
}
