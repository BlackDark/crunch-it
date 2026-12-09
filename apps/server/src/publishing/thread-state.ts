import type { Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import type { GitlabDiscussion } from "../forge/gitlab.ts";
import { isResolved, type MergeRequestTarget } from "./publish-review.ts";

type Tracked = { id: string; state: string; discussionId: string };

function resolver(discussion: GitlabDiscussion) {
  return discussion.notes.find((note) => note.resolvable)?.resolved_by?.id;
}

/**
 * Reads every Finding's thread back, because GitLab sends no event when a
 * thread is resolved: a thread a human resolved dismisses its open Finding,
 * one the Bot User resolved marks it fixed, and an unresolved thread opens a
 * dismissed Finding, or a fixed one while no other open or dismissed Finding
 * has its fingerprint.
 */
export async function syncThreads(
  sql: Sql,
  target: MergeRequestTarget,
  changeRequestId: number,
): Promise<Result<void>> {
  const tracked = await sql<Tracked[]>`
    select id::text, state, discussion_id as "discussionId" from finding
    where change_request_id = ${changeRequestId}
      and state in ('open', 'dismissed', 'fixed') and discussion_id is not null
    order by id`;
  if (tracked.length === 0) return { ok: true, value: undefined };
  const discussions = await target.forge.discussions(
    target.projectId,
    target.iid,
  );
  if (!discussions.ok) return discussions;
  const byId = new Map(discussions.value.map((d) => [d.id, d]));
  await sql.begin(async (tx) => {
    const reopenFixed: string[] = [];
    for (const finding of tracked) {
      const discussion = byId.get(finding.discussionId);
      if (!discussion) continue;
      const resolved = isResolved(discussion);
      if (finding.state === "open" && resolved) {
        const by = resolver(discussion);
        if (by === target.botUserId)
          await tx`update finding set state = 'fixed' where id = ${finding.id}`;
        else
          await tx`
            update finding set state = 'dismissed', dismissed_by = ${by ?? null}
            where id = ${finding.id}`;
      } else if (finding.state === "dismissed" && !resolved) {
        await tx`
          update finding set state = 'open', dismissed_by = null
          where id = ${finding.id}`;
      } else if (finding.state === "fixed" && !resolved) {
        reopenFixed.push(finding.id);
      }
    }
    for (const id of reopenFixed)
      await tx`
        update finding f set state = 'open'
        where f.id = ${id} and not exists (
          select from finding other
          where other.change_request_id = f.change_request_id
            and other.fingerprint = f.fingerprint
            and other.state in ('open', 'dismissed'))`;
  });
  return { ok: true, value: undefined };
}
