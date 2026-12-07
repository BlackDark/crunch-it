import { noteMarker, type Result, type RunSnapshot } from "@crunch-it/core";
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

export type RunPreparation = {
  workspace: RunWorkspace;
  headSha: string;
  refs: DiffRefs;
  diffs: GitlabDiff[];
  /** ADR 0003: the Context Ref is not a protected or default target branch. */
  commentOnly: boolean;
};

export type PrepareError =
  | { kind: "superseded" }
  | { kind: "failed"; error: string };

const findingMarkerPattern = /^crunch-it:finding:(\d+)$/;
const snapshotConfig = { language: "English", suggestionMaxLines: 10 };

/** ADR 0003: the target branch when it is protected or the default branch. */
async function contextBranch(
  context: ForgeContext,
  targetBranch: string,
): Promise<Result<{ name: string; commentOnly: boolean }>> {
  if (targetBranch === context.defaultBranch)
    return { ok: true, value: { name: targetBranch, commentOnly: false } };
  const read = await context.forge.branch(context.projectId, targetBranch);
  if (!read.ok) return read;
  if (read.value.protected)
    return { ok: true, value: { name: targetBranch, commentOnly: false } };
  if (context.defaultBranch === null)
    return { ok: false, error: "the project has no default branch" };
  return {
    ok: true,
    value: { name: context.defaultBranch, commentOnly: true },
  };
}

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
 * the merge request diff `base_sha..head_sha`, the Threads, and the Context
 * Ref under ADR 0003.
 */
export async function prepareRun(
  deps: PrepareDeps,
  context: ForgeContext,
  run: ClaimedRun,
): Promise<Result<RunPreparation, PrepareError>> {
  const fail = (error: string) =>
    ({ ok: false, error: { kind: "failed", error } }) as const;
  const mergeRequest = await readMergeRequest(context, deps.diffRefsRetryMs);
  if (!mergeRequest.ok) return fail(mergeRequest.error);
  const headSha = run.headSha ?? mergeRequest.value.sha;
  const refs = mergeRequest.value.diff_refs;
  const contextRef = await contextBranch(
    context,
    mergeRequest.value.target_branch,
  );
  if (!contextRef.ok) return fail(contextRef.error);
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
    contextRef: { kind: "branch", name: contextRef.value.name },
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
  writeSnapshot(opened.value.snapshot, {
    version: 1,
    changeRequest: {
      title: mergeRequest.value.title,
      description: mergeRequest.value.description ?? "",
    },
    diff: diffs.map((diff) => ({
      oldPath: diff.new_file ? null : diff.old_path,
      newPath: diff.deleted_file ? null : diff.new_path,
      patch: diff.diff,
    })),
    threads: snapshotThreads(discussions.value, context.botUserId),
    openFindings: await openFindings(deps.sql, run.changeRequestId),
    config: snapshotConfig,
  });
  return {
    ok: true,
    value: {
      workspace: opened.value,
      headSha,
      refs,
      diffs,
      commentOnly: contextRef.value.commentOnly,
    },
  };
}
