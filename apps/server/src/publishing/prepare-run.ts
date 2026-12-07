import {
  isIgnoredPath,
  noteMarker,
  type Result,
  type RunSnapshot,
} from "@crunch-it/core";
import { type RunConfig, snapshotConfig } from "../config/run-config.ts";
import type { Sql } from "../db/client.ts";
import { writeSnapshot } from "../engine/snapshot.ts";
import type {
  DiffRefs,
  GitlabDiff,
  GitlabDiscussion,
} from "../forge/gitlab.ts";
import type { RepoCache, RunWorkspace } from "../repo-cache/repo-cache.ts";
import type { ClaimedRun } from "../scheduling/worker.ts";
import type { ForgeContext } from "./forge-context.ts";
import { readMergeRequest } from "./publish-review.ts";
import type { ReviewScope } from "./review-scope.ts";

export type RunPreparation = {
  workspace: RunWorkspace;
  headSha: string;
  targetBranch: string;
  refs: DiffRefs;
  diffs: GitlabDiff[];
  /** The files of the diff the agent was given. */
  touchedPaths: string[];
};

export type PrepareError =
  | { kind: "superseded" }
  | { kind: "failed"; error: string };

const findingMarkerPattern = /^crunch-it:finding:(\d+)$/;

function snapshotThreads(
  discussions: GitlabDiscussion[],
  botUserId: number,
): RunSnapshot["threads"] {
  return discussions.flatMap((discussion) => {
    const notes = discussion.notes.filter((note) => !note.system);
    const root = notes[0];
    if (!root) return [];
    const marker =
      root.author.id === botUserId ? noteMarker(root.body) : undefined;
    return [
      {
        discussionId: discussion.id,
        findingId: findingMarkerPattern.exec(marker ?? "")?.[1] ?? null,
        resolved:
          notes.some((n) => n.resolvable) &&
          notes.every((n) => !n.resolvable || n.resolved === true),
        notes: notes.map((note) => ({
          author: note.author.username,
          body: note.body,
        })),
      },
    ];
  });
}

async function openFindings(sql: Sql, changeRequestId: number) {
  const rows = await sql<
    (Omit<RunSnapshot["openFindings"][number], "side" | "severity"> & {
      side: "old" | "new";
      severity: RunSnapshot["openFindings"][number]["severity"];
    })[]
  >`
    select id::text, severity, category, path, start_line as "startLine",
           end_line as "endLine", side, message
    from finding where change_request_id = ${changeRequestId} and state = 'open'
    order by id`;
  return [...rows];
}

export type PrepareDeps = {
  sql: Sql;
  repoCache: Pick<RepoCache, "openRun">;
  diffRefsRetryMs: number;
};

/**
 * Reads what a review Run needs from the Forge and opens its Run directory:
 * the merge request diff `base_sha..head_sha` (the agent sees only the part
 * its scope covers), the Threads, and the Context Ref the Run's config chose.
 */
export async function prepareRun(
  deps: PrepareDeps,
  context: ForgeContext,
  run: ClaimedRun,
  runConfig: RunConfig,
  scope: ReviewScope,
): Promise<Result<RunPreparation, PrepareError>> {
  const fail = (error: string) =>
    ({ ok: false, error: { kind: "failed", error } }) as const;
  const mergeRequest = await readMergeRequest(context, deps.diffRefsRetryMs);
  if (!mergeRequest.ok) return fail(mergeRequest.error);
  const { headSha } = scope;
  const refs = mergeRequest.value.diff_refs;
  const compared = await context.forge.compare(
    context.projectId,
    refs.base_sha,
    headSha,
  );
  if (!compared.ok) return fail(compared.error);
  const discussions = await context.forge.discussions(
    context.projectId,
    context.iid,
  );
  if (!discussions.ok) return fail(discussions.error);

  const opened = await deps.repoCache.openRun({
    projectId: context.projectRowId,
    remoteUrl: `${context.baseUrl.replace(/\/$/, "")}/${context.projectPath}.git`,
    auth: {
      origin: new URL(context.baseUrl).origin,
      authorization: `Basic ${Buffer.from(`oauth2:${context.token}`).toString("base64")}`,
    },
    targetBranch: mergeRequest.value.target_branch,
    mergeRequestIid: context.iid,
    headSha,
    baseSha: refs.base_sha,
    contextRef: runConfig.contextRef,
  });
  if (!opened.ok) {
    if (opened.error.kind === "head_not_in_merge_request")
      return { ok: false, error: { kind: "superseded" } };
    return fail(
      "message" in opened.error
        ? opened.error.message
        : `${opened.error.kind}: ${opened.error.sha}`,
    );
  }
  const diffs = compared.value.diffs;
  const diff = (scope.kind === "incremental" ? scope.diffs : diffs)
    .filter(
      (diff) =>
        !isIgnoredPath(runConfig.config, diff.new_path) ||
        !isIgnoredPath(runConfig.config, diff.old_path),
    )
    .map((diff) => ({
      oldPath: diff.new_file ? null : diff.old_path,
      newPath: diff.deleted_file ? null : diff.new_path,
      patch: diff.diff,
    }));
  const touchedPaths = [
    ...new Set(
      diff.flatMap((file) =>
        [file.oldPath, file.newPath].filter((path) => path !== null),
      ),
    ),
  ];
  writeSnapshot(opened.value.snapshot, {
    version: 1,
    changeRequest: {
      title: mergeRequest.value.title,
      description: mergeRequest.value.description ?? "",
    },
    diff,
    threads: snapshotThreads(discussions.value, context.botUserId),
    openFindings: (await openFindings(deps.sql, run.changeRequestId)).filter(
      (finding) => touchedPaths.includes(finding.path),
    ),
    config: snapshotConfig(runConfig),
  });
  return {
    ok: true,
    value: {
      workspace: opened.value,
      headSha,
      targetBranch: scope.targetBranch,
      refs,
      diffs,
      touchedPaths,
    },
  };
}
