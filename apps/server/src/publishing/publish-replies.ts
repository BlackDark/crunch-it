import { noteMarker, renderNote, replyMarker } from "@crunch-it/core";
import type { GitlabResult } from "../forge/gitlab.ts";
import type { MergeRequestTarget } from "./publish-review.ts";

export type Reply = {
  discussionId: string;
  text: string;
  /** Defaults to the reply marker of the Run and the discussion. */
  marker?: string;
};

/**
 * Posts each reply of a reply Run into its discussion, skipping those whose
 * marker the Bot User already wrote anywhere on the merge request, so a
 * resumed Run posts only the missing ones.
 */
export async function publishReplies(
  target: MergeRequestTarget,
  runId: number,
  replies: Reply[],
  verify: () => Promise<boolean>,
): Promise<GitlabResult<void>> {
  const { forge, projectId, iid, botUserId } = target;
  const discussions = await forge.discussions(projectId, iid);
  if (!discussions.ok) return discussions;
  const posted = new Set(
    discussions.value.flatMap((discussion) =>
      discussion.notes
        .filter((note) => note.author.id === botUserId)
        .map((note) => noteMarker(note.body)),
    ),
  );
  for (const reply of replies) {
    const marker = reply.marker ?? replyMarker(runId, reply.discussionId);
    if (posted.has(marker)) continue;
    if (!(await verify())) return { ok: false, error: "lease lost", status: 0 };
    const created = await forge.replyToDiscussion(
      projectId,
      iid,
      reply.discussionId,
      renderNote({ segments: [reply.text], marker }),
    );
    if (!created.ok && created.status !== 404) return created;
  }
  return { ok: true, value: undefined };
}
