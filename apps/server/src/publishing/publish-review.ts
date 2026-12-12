import { setTimeout as sleep } from "node:timers/promises";
import {
  codeBlock,
  type Finding,
  findingHeadline,
  findingMarker,
  noteMarker,
  renderNote,
} from "@crunch-it/core";
import type {
  DiffRefs,
  GitlabClient,
  GitlabDiff,
  GitlabDiscussion,
  GitlabMergeRequest,
  GitlabResult,
  ReviewerState,
} from "../forge/gitlab.ts";
import { anchor } from "./anchor.ts";

export type MergeRequestTarget = {
  forge: GitlabClient;
  projectId: number;
  iid: number;
  botUserId: number;
};

export type PublishTarget = MergeRequestTarget & {
  /** Positionless drafts publish as resolvable threads only from 18.6 on. */
  positionlessDrafts: boolean;
};

export type PlannedFinding = { id: string; finding: Finding };

export type ReviewPlan = {
  headSha: string;
  findings: PlannedFinding[];
  /** The merge request diff `base_sha..head_sha` the Findings were made on. */
  diffs: GitlabDiff[];
  reviewerState: ReviewerState | undefined;
  /** Unset on a comment-only Run, which never touches the approval. */
  approval?: "approve" | "withdraw";
};

export type Thread = { discussionId: string; noteId: number };

/** Why publishing stopped for a newer head: the check that saw it. */
export type SupersededReason =
  | "head_moved_before_drafts"
  | "head_moved_before_bulk_publish";

export type Published =
  | { state: "published"; threads: Map<string, Thread> }
  | { state: "superseded"; stopReason: SupersededReason };

export type PublishHooks = {
  /** False once the lease is lost: no further Forge write may happen. */
  verify(): Promise<boolean>;
  bulkPublished(): Promise<void>;
  diffRefsRetryMs?: number;
};

const diffRefsAttempts = 5;

/** Set once a later push fixed the Finding: the note gets the rocket and the commit. */
export type FixedIn = { sha: string; url: string };

export function findingBody(
  planned: PlannedFinding,
  anchored: boolean,
  fixedIn?: FixedIn,
) {
  const { finding } = planned;
  const heading = findingHeadline(
    // Plans staged before Findings had titles may still be resumed.
    { ...finding, title: finding.title ?? finding.category },
    fixedIn !== undefined,
  );
  const marker = findingMarker(planned.id);
  const fixedLine = fixedIn
    ? [
        `<sub>🚀 Fixed in [\`${fixedIn.sha.slice(0, 8)}\`](${fixedIn.url})</sub>`,
      ]
    : [];
  if (anchored) {
    return renderNote({
      segments: [heading, finding.message, ...fixedLine],
      suggestion:
        finding.suggestion === undefined || fixedIn
          ? undefined
          : {
              replacement: finding.suggestion,
              linesAbove: finding.endLine - finding.startLine,
            },
      marker,
    });
  }
  const lines =
    finding.startLine === finding.endLine
      ? `line ${finding.startLine}`
      : `lines ${finding.startLine}-${finding.endLine}`;
  const where = `\`${finding.path.replaceAll("`", "")}\` ${lines} (${finding.side} side)`;
  const segments = [heading, where, finding.message];
  if (finding.suggestion !== undefined && !fixedIn)
    segments.push("Suggested replacement:", codeBlock(finding.suggestion));
  segments.push(...fixedLine);
  return renderNote({ segments, marker });
}

export function botMarkers(discussions: GitlabDiscussion[], botUserId: number) {
  const found = new Map<string, Thread>();
  for (const discussion of discussions) {
    const root = discussion.notes[0];
    if (!root || root.author.id !== botUserId) continue;
    const marker = noteMarker(root.body);
    if (marker)
      found.set(marker, { discussionId: discussion.id, noteId: root.id });
  }
  return found;
}

export async function readMergeRequest(
  target: MergeRequestTarget,
  retryMs: number,
): Promise<GitlabResult<GitlabMergeRequest & { diff_refs: DiffRefs }>> {
  for (let attempt = 1; ; attempt++) {
    const read = await target.forge.mergeRequest(target.projectId, target.iid);
    if (!read.ok) return read;
    const { diff_refs } = read.value;
    if (diff_refs !== null)
      return { ok: true, value: { ...read.value, diff_refs } };
    if (attempt === diffRefsAttempts)
      return {
        ok: false,
        error: "merge request diff_refs stay null",
        status: 0,
      };
    await sleep(retryMs);
  }
}

const lost = { ok: false, error: "lease lost", status: 0 } as const;

type Drafted = GitlabResult<"published" | "superseded">;

/**
 * Unapproves before `bulk_publish` when the Verdict fell from approved, since
 * unapproving afterwards would overwrite the new reviewer state. An approval
 * that stands keeps its reviewer state, so `bulk_publish` sends none.
 */
async function settleApprovalBeforePublish(
  target: PublishTarget,
  plan: ReviewPlan,
  hooks: PublishHooks,
): Promise<GitlabResult<ReviewerState | undefined>> {
  if (plan.approval === undefined)
    return { ok: true, value: plan.reviewerState };
  const { forge, projectId, iid, botUserId } = target;
  const approvedBy = await forge.approvedBy(projectId, iid);
  if (!approvedBy.ok) return approvedBy;
  if (!approvedBy.value.includes(botUserId))
    return { ok: true, value: plan.reviewerState };
  if (plan.approval === "approve") return { ok: true, value: undefined };
  if (!(await hooks.verify())) return lost;
  const withdrawn = await forge.unapprove(projectId, iid);
  if (!withdrawn.ok && withdrawn.status !== 404) return withdrawn;
  return { ok: true, value: plan.reviewerState };
}

export type Approval = "approved" | "conflict";

/**
 * Step 8: approves the head the Review covered, unless the Bot User's
 * approval already stands. A 409 means a push moved the head.
 */
export async function approveHead(
  target: MergeRequestTarget,
  headSha: string,
  verify: () => Promise<boolean>,
): Promise<GitlabResult<Approval>> {
  const { forge, projectId, iid, botUserId } = target;
  const approvedBy = await forge.approvedBy(projectId, iid);
  if (!approvedBy.ok) return approvedBy;
  if (approvedBy.value.includes(botUserId))
    return { ok: true, value: "approved" };
  if (!(await verify())) return lost;
  const approved = await forge.approve(projectId, iid, headSha);
  if (approved.ok) return { ok: true, value: "approved" };
  if (approved.status === 409) return { ok: true, value: "conflict" };
  return approved;
}

/** Deletes every pending draft note authored by the Bot User on the MR. */
export async function clearBotDrafts(
  target: Pick<PublishTarget, "forge" | "projectId" | "iid" | "botUserId">,
  verify: () => Promise<boolean>,
) {
  const { forge, projectId, iid, botUserId } = target;
  const drafts = await forge.draftNotes(projectId, iid);
  if (!drafts.ok) return drafts;
  for (const draft of drafts.value.filter((d) => d.author_id === botUserId)) {
    if (!(await verify())) return lost;
    const deleted = await forge.deleteDraftNote(projectId, iid, draft.id);
    if (!deleted.ok && deleted.status !== 404) return deleted;
  }
  return { ok: true as const };
}

/** Steps 2 to 4: drafts for anchored Findings and one `bulk_publish`. */
async function draftAndBulkPublish(
  target: PublishTarget,
  plan: ReviewPlan,
  refs: DiffRefs,
  hooks: PublishHooks,
): Promise<Drafted> {
  const { forge, projectId, iid } = target;
  const cleared = await clearBotDrafts(target, hooks.verify);
  if (!cleared.ok) return cleared;

  const created: number[] = [];
  for (const planned of plan.findings) {
    const position = anchor(planned.finding, plan.diffs, refs);
    if (position === undefined && !target.positionlessDrafts) continue;
    if (!(await hooks.verify())) return lost;
    const draft = await forge.createDraftNote(
      projectId,
      iid,
      findingBody(planned, position !== undefined),
      position,
    );
    if (!draft.ok) return draft;
    created.push(draft.value.id);
  }

  const head = await forge.mergeRequest(projectId, iid);
  if (!head.ok) return head;
  if (head.value.sha !== plan.headSha) {
    for (const draftId of created) {
      if (!(await hooks.verify())) return lost;
      await forge.deleteDraftNote(projectId, iid, draftId);
    }
    return { ok: true, value: "superseded" };
  }
  const settled = await settleApprovalBeforePublish(target, plan, hooks);
  if (!settled.ok) return settled;
  const reviewerState =
    created.length > 0
      ? { ok: true as const, value: settled.value }
      : await changedReviewerState(target, settled.value);
  if (!reviewerState.ok) return reviewerState;
  if (created.length > 0 || reviewerState.value !== undefined) {
    if (!(await hooks.verify())) return lost;
    const published = await forge.bulkPublish(
      projectId,
      iid,
      reviewerState.value,
    );
    if (!published.ok) return published;
  }
  await hooks.bulkPublished();
  return { ok: true, value: "published" };
}

/**
 * Drops a reviewer state the Bot User already holds: GitLab writes a system
 * note, and notifies the author, for every `bulk_publish` that carries one,
 * even when the state stays the same (docs/gitlab-behaviour.md, Q3). Only
 * without drafts: creating one sets the state to `review_started`, so a
 * Review with drafts must send its state again.
 */
async function changedReviewerState(
  target: PublishTarget,
  state: ReviewerState | undefined,
): Promise<GitlabResult<ReviewerState | undefined>> {
  if (state === undefined) return { ok: true, value: undefined };
  const reviewers = await target.forge.reviewers(target.projectId, target.iid);
  if (!reviewers.ok) return reviewers;
  const current = reviewers.value.find(
    (r) => r.user.id === target.botUserId,
  )?.state;
  return { ok: true, value: current === state ? undefined : state };
}

/**
 * Publishes a Review following the publishing steps in docs/data-model.md,
 * safe to repeat after a crash: once `bulk_publish` succeeded (`bulkPublished`)
 * or a marker of the plan is on the Forge, it skips the drafts and posts each
 * Finding still missing as a positionless discussion.
 */
export async function publishReview(
  target: PublishTarget,
  plan: ReviewPlan,
  hooks: PublishHooks,
  bulkPublished = false,
): Promise<GitlabResult<Published>> {
  const { forge, projectId, iid, botUserId } = target;
  const markerOf = (planned: PlannedFinding) => findingMarker(planned.id);
  const discussions = await forge.discussions(projectId, iid);
  if (!discussions.ok) return discussions;
  const posted = botMarkers(discussions.value, botUserId);
  const anyPosted = plan.findings.some((f) => posted.has(markerOf(f)));
  if (anyPosted && !bulkPublished) await hooks.bulkPublished();

  if (!bulkPublished && !anyPosted) {
    const mergeRequest = await readMergeRequest(
      target,
      hooks.diffRefsRetryMs ?? 1000,
    );
    if (!mergeRequest.ok) return mergeRequest;
    const refs = mergeRequest.value.diff_refs;
    if (refs.head_sha !== plan.headSha)
      return {
        ok: true,
        value: { state: "superseded", stopReason: "head_moved_before_drafts" },
      };
    const drafted = await draftAndBulkPublish(target, plan, refs, hooks);
    if (!drafted.ok) return drafted;
    if (drafted.value === "superseded")
      return {
        ok: true,
        value: {
          state: "superseded",
          stopReason: "head_moved_before_bulk_publish",
        },
      };
  }

  const readBack = await forge.discussions(projectId, iid);
  if (!readBack.ok) return readBack;
  const afterPublish = botMarkers(readBack.value, botUserId);
  for (const planned of plan.findings) {
    if (afterPublish.has(markerOf(planned))) continue;
    if (!(await hooks.verify())) return lost;
    const discussion = await forge.createDiscussion(
      projectId,
      iid,
      findingBody(planned, false),
    );
    if (!discussion.ok) return discussion;
  }

  const final = await forge.discussions(projectId, iid);
  if (!final.ok) return final;
  const threads = botMarkers(final.value, botUserId);
  return {
    ok: true,
    value: {
      state: "published",
      threads: new Map(
        plan.findings.flatMap((planned) => {
          const thread = threads.get(markerOf(planned));
          return thread ? [[planned.id, thread] as const] : [];
        }),
      ),
    },
  };
}

export type Resolution = {
  findingId: string;
  discussionId: string;
  /** Plans staged before fixed notes were edited lack it; their notes stay as they are. */
  finding?: Finding;
};

export const isResolved = (discussion: GitlabDiscussion) =>
  discussion.notes.some((n) => n.resolvable) &&
  discussion.notes.every((n) => !n.resolvable || n.resolved === true);

/**
 * Step 7: resolves the discussions of fixed Findings and reports each one the
 * Forge confirms, also one an earlier attempt already resolved.
 */
/** Marks the Finding note fixed: rocket in front, the fixing commit at the bottom, no suggestion. */
async function markFixed(
  target: MergeRequestTarget,
  discussion: GitlabDiscussion,
  resolution: Resolution,
  fixedIn: FixedIn,
) {
  const root = discussion.notes[0];
  if (!resolution.finding || !root || root.author.id !== target.botUserId)
    return { ok: true as const, value: undefined };
  const body = findingBody(
    { id: resolution.findingId, finding: resolution.finding },
    root.position != null,
    fixedIn,
  );
  if (root.body === body) return { ok: true as const, value: undefined };
  const edited = await target.forge.editNote(
    target.projectId,
    target.iid,
    root.id,
    body,
  );
  return !edited.ok && edited.status === 404
    ? { ok: true as const, value: undefined }
    : edited;
}

export async function resolveFixed(
  target: MergeRequestTarget,
  resolutions: Resolution[],
  hooks: {
    verify(): Promise<boolean>;
    fixed(findingId: string): Promise<void>;
    fixedIn: FixedIn;
  },
): Promise<GitlabResult<void>> {
  if (resolutions.length === 0) return { ok: true, value: undefined };
  const { forge, projectId, iid } = target;
  const discussions = await forge.discussions(projectId, iid);
  if (!discussions.ok) return discussions;
  const byId = new Map(discussions.value.map((d) => [d.id, d]));
  for (const resolution of resolutions) {
    const { findingId, discussionId } = resolution;
    const discussion = byId.get(discussionId);
    if (!discussion) continue;
    if (!(await hooks.verify())) return lost;
    const marked = await markFixed(
      target,
      discussion,
      resolution,
      hooks.fixedIn,
    );
    if (!marked.ok) return marked;
    if (!isResolved(discussion)) {
      if (!(await hooks.verify())) return lost;
      const resolved = await forge.resolveDiscussion(
        projectId,
        iid,
        discussionId,
      );
      if (!resolved.ok && resolved.status === 404) continue;
      if (!resolved.ok) return resolved;
    }
    await hooks.fixed(findingId);
  }
  return { ok: true, value: undefined };
}
