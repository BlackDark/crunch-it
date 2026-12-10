import { createHash } from "node:crypto";
import {
  accessLevels,
  type LearningCaps,
  type LearningProposal,
  learningMarker,
  type Result,
  type RunSnapshot,
} from "@crunch-it/core";
import type postgres from "postgres";
import type { Sql } from "../db/client.ts";
import type { GitlabResult } from "../forge/gitlab.ts";
import { stated } from "../learnings/learning-command.ts";
import {
  type LearningTarget,
  markApplied,
  proposeLearning,
  runLearnings,
} from "../learnings/learning-store.ts";
import type { ForgeContext } from "./forge-context.ts";
import { publishReplies } from "./publish-replies.ts";

/** What a Run takes from the Learnings. */
export type RunLearnings = {
  learnings: RunSnapshot["learnings"];
  /** Active Learnings past the caps. */
  leftOut: number;
  /** Findings the Run may propose a Learning from. */
  dismissedFindings: RunSnapshot["dismissedFindings"];
};

export const noLearnings: RunLearnings = {
  learnings: [],
  leftOut: 0,
  dismissedFindings: [],
};

/** What a Run reported, staged in its plan. */
export type PlannedLearnings = {
  applied: number[];
  proposals: LearningProposal[];
};

/** A Run offers at most this many dismissed Findings, oldest first. */
const maxOffered = 10;

export async function learningTarget(
  sql: Sql,
  context: Pick<ForgeContext, "projectRowId" | "projectPath">,
): Promise<LearningTarget> {
  const [project] = await sql<{ forgeInstanceId: string }[]>`
    select forge_instance_id as "forgeInstanceId" from project
    where id = ${context.projectRowId}`;
  return {
    forgeInstanceId: Number(project?.forgeInstanceId),
    projectId: context.projectRowId,
    projectPath: context.projectPath,
  };
}

/** A user's access level on the Project; 0 for a non-member. */
export type RoleOf = (userId: number) => Promise<Result<number>>;

/**
 * Dismissed Findings not offered before and without a Learning, dismissed by
 * someone with at least Developer role. Thread sync records the dismisser
 * without checking the role, so the check is here.
 */
async function proposableFindings(
  sql: Sql,
  changeRequestId: number,
  roleOf: RoleOf,
): Promise<Result<RunLearnings["dismissedFindings"]>> {
  const rows = await sql<
    (RunLearnings["dismissedFindings"][number] & { dismissedBy: string })[]
  >`
    select f.id::text, coalesce(f.title, f.category) as title, f.message,
           f.path, f.dismissed_by as "dismissedBy"
    from finding f
    where f.change_request_id = ${changeRequestId} and f.state = 'dismissed'
      and f.dismissed_by is not null and f.learning_offered_at is null
      and not exists (select from learning l where l.source_finding_id = f.id)
    order by f.id`;
  const roles = new Map<string, number>();
  const offered: RunLearnings["dismissedFindings"] = [];
  for (const { dismissedBy, ...finding } of rows) {
    if (offered.length >= maxOffered) break;
    if (!roles.has(dismissedBy)) {
      const role = await roleOf(Number(dismissedBy));
      if (!role.ok) return role;
      roles.set(dismissedBy, role.value);
    }
    if ((roles.get(dismissedBy) ?? 0) >= accessLevels.developer)
      offered.push(finding);
  }
  return { ok: true, value: offered };
}

/**
 * The active Learnings of a Run within the caps and, for a review Run on a
 * Change Request not from a fork, the dismissed Findings it may propose from.
 */
export async function loadRunLearnings(
  sql: Sql,
  input: {
    target: LearningTarget;
    caps: LearningCaps;
    changeRequestId: number;
    offerDismissed: boolean;
    roleOf: RoleOf;
  },
): Promise<Result<RunLearnings>> {
  const { learnings, leftOut } = await runLearnings(
    sql,
    input.target,
    input.caps,
  );
  const dismissed = input.offerDismissed
    ? await proposableFindings(sql, input.changeRequestId, input.roleOf)
    : { ok: true as const, value: [] };
  if (!dismissed.ok) return dismissed;
  return {
    ok: true,
    value: {
      learnings: learnings.map(({ id, text }) => ({ id, text })),
      leftOut,
      dismissedFindings: dismissed.value,
    },
  };
}

/** The config hash with the Learnings a Run used; unchanged without any. */
export function withLearningsHash(
  hash: string,
  learnings: RunLearnings["learnings"],
) {
  if (learnings.length === 0) return hash;
  return createHash("sha256")
    .update(JSON.stringify({ hash, learnings }))
    .digest("hex");
}

export const leftOutNotice = (count: number) =>
  `${count} active Learning${count === 1 ? " was" : "s were"} left out: the Learnings that reach this Project pass the host's cap.`;

/** Each offered Finding is offered once, whether the Run proposed from it or not. */
export async function markOffered(
  tx: postgres.TransactionSql,
  changeRequestId: number,
  findingIds: string[],
) {
  if (findingIds.length === 0) return;
  await tx`
    update finding set learning_offered_at = now()
    where change_request_id = ${changeRequestId}
      and id = any(${findingIds}::bigint[])`;
}

const list = (ids: number[]) => ids.map((id) => `#${id}`).join(", ");

/**
 * Marks the applied Learnings, creates one pending Learning per proposal
 * within the pending cap and replies in the Finding's Thread under a marker,
 * so a resumed Run neither inserts nor posts twice. Returns the notices for
 * the Status Comment.
 */
export async function publishLearnings(
  sql: Sql,
  context: ForgeContext,
  run: { id: number; changeRequestId: number },
  planned: PlannedLearnings,
  options: {
    caps: LearningCaps;
    verify: () => Promise<boolean>;
    learningUrl?: (id: number) => string;
  },
): Promise<GitlabResult<string[]>> {
  await markApplied(sql, planned.applied);
  const notices =
    planned.applied.length > 0
      ? [`This Review applied Learnings ${list(planned.applied)}.`]
      : [];
  if (planned.proposals.length === 0) return { ok: true, value: notices };
  const target = await learningTarget(sql, context);
  const threads = new Map(
    (
      await sql<{ id: string; discussionId: string }[]>`
        select id::text, discussion_id as "discussionId" from finding
        where change_request_id = ${run.changeRequestId}
          and id = any(${planned.proposals.map((p) => p.findingId)}::bigint[])
          and discussion_id is not null`
    ).map((row) => [row.id, row.discussionId]),
  );
  const replies = [];
  let dropped = 0;
  let pendingCap = options.caps.maxPending;
  for (const proposal of planned.proposals) {
    const discussionId = threads.get(proposal.findingId);
    if (discussionId === undefined) continue;
    const proposed = await proposeLearning(
      sql,
      target,
      {
        text: proposal.text,
        active: false,
        source: "finding",
        author: context.botUsername ?? "crunch-it",
        sourceFindingId: Number(proposal.findingId),
      },
      options.caps,
    );
    if (!proposed.ok) {
      dropped++;
      if (proposed.error.kind === "cap") pendingCap = proposed.error.limit;
      continue;
    }
    // A Learning an earlier attempt created may have been reset or accepted since.
    if (proposed.value.state !== "pending") continue;
    replies.push({
      discussionId,
      text: stated(
        proposed.value,
        context.botUsername ?? "crunch-it",
        options.learningUrl,
      ),
      marker: learningMarker(proposed.value.id),
    });
  }
  const posted = await publishReplies(context, run.id, replies, options.verify);
  if (!posted.ok) return posted;
  if (dropped > 0)
    notices.push(
      `${dropped} proposed Learning${dropped === 1 ? " was" : "s were"} dropped: this Project has reached its cap of ${pendingCap} pending Learnings.`,
    );
  return { ok: true, value: notices };
}
