import type { Sql } from "../db/client.ts";
import type { GitlabDiff, GitlabResult } from "../forge/gitlab.ts";
import type { ClaimedRun } from "../scheduling/worker.ts";
import { isOverForgeLimit } from "./budgets.ts";
import { diffPaths } from "./findings-to-judge.ts";
import type { MergeRequestTarget } from "./publish-review.ts";

export type ReviewScope = {
  headSha: string;
  targetBranch: string;
} & (
  | { kind: "full"; notice?: string }
  | {
      kind: "incremental";
      diffs: GitlabDiff[];
      reviewedCommitIds?: ReadonlySet<string>;
    }
  | {
      kind: "unchanged";
      notice: string;
      /** The merge request diff when the head moved: Findings in files it no longer has are settled. */
      change?: { diffs: GitlabDiff[]; baseSha: string };
    }
);

const changedLines = (patch: string) =>
  patch
    .split("\n")
    .filter((line) => line.startsWith("+") || line.startsWith("-"));

function hunks(patch: string) {
  const found: string[][] = [];
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) found.push([]);
    found.at(-1)?.push(line);
  }
  return found.map((hunk) => `${hunk.join("\n").replace(/\n+$/, "")}\n`);
}

/**
 * The part of the current merge request diff that was not in the reviewed
 * one: each hunk with an added or removed line the reviewed diff of that file
 * did not have. A file whose reviewed changes were only taken back keeps its
 * whole diff, so its open Findings can still be resolved. A file GitLab sent
 * without a diff is kept whole: only the checkout can tell what changed.
 */
export function incrementalDiffs(
  current: GitlabDiff[],
  reviewed: GitlabDiff[],
): GitlabDiff[] {
  return current.flatMap((diff) => {
    if (isOverForgeLimit(diff)) return [diff];
    const before =
      reviewed.find((r) => r.new_path === diff.new_path) ??
      reviewed.find((r) => r.old_path === diff.old_path);
    const unseen = new Map<string, number>();
    for (const line of changedLines(before?.diff ?? ""))
      unseen.set(line, (unseen.get(line) ?? 0) + 1);
    const kept = hunks(diff.diff).filter((hunk) => {
      let changed = false;
      for (const line of changedLines(hunk)) {
        const count = unseen.get(line) ?? 0;
        if (count > 0) unseen.set(line, count - 1);
        else changed = true;
      }
      return changed;
    });
    if (kept.length > 0) return [{ ...diff, diff: kept.join("") }];
    const takenBack = [...unseen.values()].some((count) => count > 0);
    return takenBack ? [diff] : [];
  });
}

type MergeRequestHead = {
  sha: string;
  targetBranch: string;
  baseSha: string;
};

/**
 * Decides between a Full Review, an Incremental Review of what changed in the
 * merge request diff since `last_reviewed_sha`, and no review when nothing did.
 */
export async function reviewScope(
  sql: Sql,
  target: MergeRequestTarget,
  run: ClaimedRun,
  head: MergeRequestHead,
  maxDiffBytes: number,
): Promise<GitlabResult<ReviewScope>> {
  const { forge, projectId } = target;
  const headSha = run.headSha ?? head.sha;
  const scope = { headSha, targetBranch: head.targetBranch };
  const full = (notice?: string) =>
    ({ ok: true, value: { ...scope, kind: "full", notice } }) as const;
  const [row] = await sql<
    { sha: string | null; targetBranch: string | null }[]
  >`
    select last_reviewed_sha as sha,
      last_reviewed_target_branch as "targetBranch"
    from change_request where id = ${run.changeRequestId}`;
  const lastSha = row?.sha ?? null;
  if (run.kind === "full_review" || lastSha === null) return full();
  if (row?.targetBranch && row.targetBranch !== head.targetBranch)
    return full(
      `The target branch changed from \`${row.targetBranch}\` to \`${head.targetBranch}\`, so this is a Full Review.`,
    );
  const unchanged = {
    ok: true,
    value: {
      ...scope,
      kind: "unchanged",
      notice: `Nothing changed in the merge request diff since the last Review at \`${lastSha.slice(0, 8)}\`, so only the thread states and the Verdict were checked again.`,
    },
  } as const;
  if (lastSha === headSha) return unchanged;

  const mergeBase = await forge.mergeBase(projectId, [lastSha, headSha]);
  if (!mergeBase.ok && mergeBase.status !== 400 && mergeBase.status !== 404)
    return mergeBase;
  if (!mergeBase.ok || mergeBase.value.id !== lastSha)
    return full(
      `The last reviewed commit \`${lastSha.slice(0, 8)}\` is no longer part of the source branch, so this is a Full Review.`,
    );
  const current = await forge.compare(
    projectId,
    head.baseSha,
    headSha,
    true,
    maxDiffBytes,
  );
  if (!current.ok) return current;
  const reviewed = await forge.compare(
    projectId,
    head.baseSha,
    lastSha,
    false,
    maxDiffBytes,
  );
  if (!reviewed.ok) return reviewed;
  const diffs = incrementalDiffs(current.value.diffs, reviewed.value.diffs);
  if (diffs.length === 0) {
    const paths = diffPaths(current.value.diffs);
    const takenBack = reviewed.value.diffs.some(
      (file) => !paths.has(file.new_path) && !paths.has(file.old_path),
    );
    return {
      ok: true,
      value: {
        ...unchanged.value,
        ...(takenBack && {
          notice: `Since the last Review at \`${lastSha.slice(0, 8)}\` changes were only taken back, so there was no new code to review.`,
        }),
        change: { diffs: current.value.diffs, baseSha: head.baseSha },
      },
    };
  }
  const reviewedCommitIds = new Set(
    (reviewed.value.commits ?? []).map((commit) => commit.id),
  );
  return {
    ok: true,
    value: { ...scope, kind: "incremental", diffs, reviewedCommitIds },
  };
}
