import { setTimeout as sleep } from "node:timers/promises";
import {
  codeBlock,
  type Finding,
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
};

export type Thread = { discussionId: string; noteId: number };

export type Published =
  | { state: "published"; threads: Map<string, Thread> }
  | { state: "superseded" };

export type PublishHooks = {
  /** False once the lease is lost: no further Forge write may happen. */
  verify(): Promise<boolean>;
  bulkPublished(): Promise<void>;
  diffRefsRetryMs?: number;
};

const diffRefsAttempts = 5;

function findingBody(planned: PlannedFinding, anchored: boolean) {
  const { finding } = planned;
  const heading = `**${finding.severity}** · ${finding.category}`;
  const marker = findingMarker(planned.id);
  if (anchored) {
    return renderNote({
      segments: [heading, finding.message],
      suggestion:
        finding.suggestion === undefined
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
  const where = `${heading} · \`${finding.path.replaceAll("`", "")}\` ${lines} (${finding.side} side)`;
  const segments = [where, finding.message];
  if (finding.suggestion !== undefined)
    segments.push("Suggested replacement:", codeBlock(finding.suggestion));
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

/** Steps 2 to 4: drafts for anchored Findings and one `bulk_publish`. */
async function draftAndBulkPublish(
  target: PublishTarget,
  plan: ReviewPlan,
  refs: DiffRefs,
  hooks: PublishHooks,
): Promise<Drafted> {
  const { forge, projectId, iid, botUserId } = target;
  const drafts = await forge.draftNotes(projectId, iid);
  if (!drafts.ok) return drafts;
  for (const draft of drafts.value.filter((d) => d.author_id === botUserId)) {
    if (!(await hooks.verify())) return lost;
    const deleted = await forge.deleteDraftNote(projectId, iid, draft.id);
    if (!deleted.ok && deleted.status !== 404) return deleted;
  }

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
  if (!(await hooks.verify())) return lost;
  const published = await forge.bulkPublish(projectId, iid, plan.reviewerState);
  if (!published.ok) return published;
  await hooks.bulkPublished();
  return { ok: true, value: "published" };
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
      return { ok: true, value: { state: "superseded" } };
    const drafted = await draftAndBulkPublish(target, plan, refs, hooks);
    if (!drafted.ok) return drafted;
    if (drafted.value === "superseded")
      return { ok: true, value: { state: "superseded" } };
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

export type Resolution = { findingId: string; discussionId: string };

export const isResolved = (discussion: GitlabDiscussion) =>
  discussion.notes.some((n) => n.resolvable) &&
  discussion.notes.every((n) => !n.resolvable || n.resolved === true);

/**
 * Step 7: resolves the discussions of fixed Findings and reports each one the
 * Forge confirms, also one an earlier attempt already resolved.
 */
export async function resolveFixed(
  target: MergeRequestTarget,
  resolutions: Resolution[],
  hooks: {
    verify(): Promise<boolean>;
    fixed(findingId: string): Promise<void>;
  },
): Promise<GitlabResult<void>> {
  if (resolutions.length === 0) return { ok: true, value: undefined };
  const { forge, projectId, iid } = target;
  const discussions = await forge.discussions(projectId, iid);
  if (!discussions.ok) return discussions;
  const byId = new Map(discussions.value.map((d) => [d.id, d]));
  for (const { findingId, discussionId } of resolutions) {
    const discussion = byId.get(discussionId);
    if (!discussion) continue;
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
