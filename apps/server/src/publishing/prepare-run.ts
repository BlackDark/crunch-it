import {
  type Budgets,
  isIgnoredPath,
  noteMarker,
  type Result,
  type RunSnapshot,
  statusMarker,
  trimSlashes,
} from "@crunch-it/core";
import { type RunConfig, snapshotConfig } from "../config/run-config.ts";
import type { Sql } from "../db/client.ts";
import { writeSnapshot } from "../engine/snapshot.ts";
import {
  type DiffRefs,
  diffTooLarge,
  type GitlabCommit,
  type GitlabDiff,
  type GitlabDiscussion,
  type GitlabNote,
} from "../forge/gitlab.ts";
import type { RepoCache, RunWorkspace } from "../repo-cache/repo-cache.ts";
import type { ClaimedRun } from "../scheduling/worker.ts";
import {
  type BudgetSkip,
  diffCeilingNotice,
  forgeLimitNotice,
  isOverForgeLimit,
  sizeCap,
} from "./budgets.ts";
import {
  type FindingsToJudge,
  findingsToJudge,
  openFindings,
} from "./findings-to-judge.ts";
import type { ForgeContext } from "./forge-context.ts";
import { readMergeRequest } from "./publish-review.ts";
import type { ReviewScope } from "./review-scope.ts";
import { noLearnings, type RunLearnings } from "./run-learnings.ts";

export type RunPreparation = {
  workspace: RunWorkspace;
  headSha: string;
  targetBranch: string;
  refs: DiffRefs;
  /** GitLab's diffs: a Finding anchors only where GitLab has a diff line. */
  diffs: GitlabDiff[];
  /** The earlier Findings this Review settles. */
  judge: FindingsToJudge;
  notices: string[];
};

export type PrepareError =
  | { kind: "superseded"; stopReason: "head_not_in_merge_request" }
  | ({ kind: "skipped" } & BudgetSkip)
  | { kind: "failed"; error: string };

const findingMarkerPattern = /^crunch-it:finding:(\d+)$/;

/** What a reply Run must answer: its Threads in the order they asked, and the notes that asked. */
export async function replyTriggers(sql: Sql, runId: number) {
  const rows = await sql<{ discussionId: string; noteId: number }[]>`
    select discussion_id as "discussionId", note_id::float8 as "noteId"
    from run_trigger where run_id = ${runId} and kind <> 'command'
    order by id`;
  return {
    discussionIds: [...new Set(rows.map((row) => row.discussionId))],
    noteIds: new Set(rows.map((row) => row.noteId)),
  };
}

function threadPosition(root: GitlabNote) {
  if (!root.position) return undefined;
  const { new_line, old_line, new_path, old_path } = root.position;
  if (new_line) return { path: new_path, line: new_line, side: "new" as const };
  if (old_line) return { path: old_path, line: old_line, side: "old" as const };
  return undefined;
}

const withoutMarker = (body: string) =>
  noteMarker(body) === undefined
    ? body
    : body.trimEnd().split("\n").slice(0, -1).join("\n").trimEnd();

/**
 * The discussions the agent sees. The Status Comment is left out, unless
 * someone asked in it: it repeats the Findings and the last walkthrough.
 * `askedNoteIds` are the notes a reply Run answers; a later note has its own Run.
 */
export function snapshotThreads(
  discussions: GitlabDiscussion[],
  botUserId: number,
  askedNoteIds: ReadonlySet<number>,
): RunSnapshot["threads"] {
  return discussions.flatMap((discussion) => {
    const notes = discussion.notes.filter((note) => !note.system);
    const root = notes[0];
    if (!root) return [];
    const marker =
      root.author.id === botUserId ? noteMarker(root.body) : undefined;
    if (
      marker === statusMarker &&
      !notes.some((note) => askedNoteIds.has(note.id))
    )
      return [];
    const resolved =
      notes.some((n) => n.resolvable) &&
      notes.every((n) => !n.resolvable || n.resolved === true);
    const by = notes.find((n) => n.resolvable)?.resolved_by?.id;
    return [
      {
        discussionId: discussion.id,
        findingId: findingMarkerPattern.exec(marker ?? "")?.[1] ?? null,
        resolved,
        ...(resolved &&
          by !== undefined && {
            resolvedBy: by === botUserId ? ("you" as const) : "person",
          }),
        position: threadPosition(root),
        notes: notes.map((note) => ({
          author: note.author.username,
          ...(note.author.id === botUserId
            ? { you: true as const, body: withoutMarker(note.body) }
            : { body: note.body }),
          ...(askedNoteIds.has(note.id) && { asks: true as const }),
        })),
      },
    ];
  });
}

export type PrepareDeps = {
  sql: Sql;
  repoCache: Pick<RepoCache, "openRun">;
  diffRefsRetryMs: number;
  budgets: Budgets;
};

type ReviewedDiff = {
  oldPath: string | null;
  newPath: string | null;
  patch: string;
};

/**
 * The diff the agent reads: the Review's scope without ignored files and
 * without files that have no diff, each of those with a notice.
 */
function reviewedDiff(
  runConfig: RunConfig,
  budgets: Budgets,
  diffs: GitlabDiff[],
) {
  const notices: string[] = [];
  const diff: ReviewedDiff[] = [];
  for (const file of diffs) {
    if (
      isIgnoredPath(runConfig.config, file.new_path) &&
      isIgnoredPath(runConfig.config, file.old_path)
    )
      continue;
    if (isOverForgeLimit(file)) {
      notices.push(forgeLimitNotice(file.new_path, budgets));
      continue;
    }
    diff.push({
      oldPath: file.new_file ? null : file.old_path,
      newPath: file.deleted_file ? null : file.new_path,
      patch: file.diff,
    });
  }
  return { diff, notices };
}

/**
 * Fills in, from the checkout, the diff of each file GitLab left out because
 * it is over GitLab's size limits. A file whose own diff is over `maxBytes`,
 * or that has no text diff, stays left out.
 */
async function withCheckoutPatches(
  workspace: RunWorkspace,
  maxBytes: number,
  diffs: GitlabDiff[],
): Promise<Result<GitlabDiff[]>> {
  const filled: GitlabDiff[] = [];
  for (const file of diffs) {
    if (!isOverForgeLimit(file)) {
      filled.push(file);
      continue;
    }
    const patch = await workspace.patch([
      ...new Set([file.old_path, file.new_path]),
    ]);
    if (!patch.ok) return patch;
    const fits =
      patch.value !== "" && Buffer.byteLength(patch.value) <= maxBytes;
    filled.push(
      fits
        ? { ...file, diff: patch.value, collapsed: false, too_large: false }
        : file,
    );
  }
  return { ok: true, value: filled };
}

const maxSnapshotCommits = 20;
const maxCommitMessageBytes = 300;

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const ellipsisBytes = Buffer.byteLength("…", "utf8");
  let out = "";
  for (const ch of text) {
    if (Buffer.byteLength(out + ch, "utf8") > maxBytes - ellipsisBytes) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

/**
 * Filters merge commits, strips author PII, truncates bodies, caps count
 * (keeping newest commits last), and marks new commits on incremental reviews.
 */
export function snapshotCommits(
  commits: readonly GitlabCommit[] | undefined,
  reviewedCommitIds?: ReadonlySet<string>,
): RunSnapshot["changeRequest"]["commits"] {
  if (!commits || commits.length === 0) return [];
  const nonMerge = commits.filter(
    (commit) => (commit.parent_ids?.length ?? 0) <= 1,
  );
  // Sort oldest-first when timestamps are present so slice(-20) always keeps the newest commits regardless of Forge ordering.
  const ordered = nonMerge.every((c) => c.created_at !== undefined)
    ? [...nonMerge].sort(
        (a, b) =>
          Date.parse(a.created_at as string) -
          Date.parse(b.created_at as string),
      )
    : nonMerge;
  const kept = ordered.slice(-maxSnapshotCommits);
  return kept.map((commit) => {
    const rawBody = (commit.message ?? commit.title).trim();
    const firstNewline = rawBody.indexOf("\n");
    const body =
      firstNewline === -1 ? "" : rawBody.slice(firstNewline + 1).trim();
    return {
      id: commit.id.slice(0, 12),
      title: truncateUtf8(commit.title.trim(), maxCommitMessageBytes),
      message: body ? truncateUtf8(body, maxCommitMessageBytes) : "",
      ...(reviewedCommitIds !== undefined
        ? { isNew: !reviewedCommitIds.has(commit.id) }
        : {}),
    };
  });
}

function changedFiles(runConfig: RunConfig, diffs: GitlabDiff[]) {
  const lines = (patch: string, sign: string) =>
    patch.split("\n").filter((line) => line.startsWith(sign)).length;
  return diffs
    .filter(
      (file) =>
        !isIgnoredPath(runConfig.config, file.new_path) ||
        !isIgnoredPath(runConfig.config, file.old_path),
    )
    .map((file) => ({
      path: file.new_path,
      added: lines(file.diff, "+"),
      removed: lines(file.diff, "-"),
    }));
}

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
  learnings: RunLearnings = noLearnings,
  askedNoteIds: ReadonlySet<number> = new Set(),
): Promise<Result<RunPreparation, PrepareError>> {
  const fail = (error: string) =>
    ({ ok: false, error: { kind: "failed", error } }) as const;
  const skip = (skipped: BudgetSkip) =>
    ({ ok: false, error: { kind: "skipped", ...skipped } }) as const;
  const mergeRequest = await readMergeRequest(context, deps.diffRefsRetryMs);
  if (!mergeRequest.ok) return fail(mergeRequest.error);
  const { headSha } = scope;
  const refs = mergeRequest.value.diff_refs;
  const compared = await context.forge.compare(
    context.projectId,
    refs.base_sha,
    headSha,
    true,
    deps.budgets.rawDiffMaxBytes,
  );
  if (!compared.ok && compared.status === diffTooLarge)
    return skip(diffCeilingNotice(deps.budgets));
  if (!compared.ok) return fail(compared.error);
  const discussions = await context.forge.discussions(
    context.projectId,
    context.iid,
  );
  if (!discussions.ok) return fail(discussions.error);

  const opened = await deps.repoCache.openRun({
    projectId: context.projectRowId,
    remoteUrl: `${trimSlashes(context.baseUrl)}/${context.projectPath}.git`,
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
      return {
        ok: false,
        error: { kind: "superseded", stopReason: "head_not_in_merge_request" },
      };
    return fail(
      "message" in opened.error
        ? opened.error.message
        : `${opened.error.kind}: ${opened.error.sha}`,
    );
  }
  const workspace = opened.value;
  const leave = async <T>(result: T) => {
    await workspace.release();
    return result;
  };
  const filled = await withCheckoutPatches(
    workspace,
    deps.budgets.maxBytes,
    compared.value.diffs,
  );
  if (!filled.ok) return leave(fail(filled.error));
  const scoped =
    scope.kind === "incremental"
      ? await withCheckoutPatches(workspace, deps.budgets.maxBytes, scope.diffs)
      : filled;
  if (!scoped.ok) return leave(fail(scoped.error));
  const { diff, notices } = reviewedDiff(runConfig, deps.budgets, scoped.value);
  const overCap =
    run.kind !== "review"
      ? undefined
      : sizeCap(
          deps.budgets,
          diff.map((file) => file.patch),
        );
  if (overCap) return leave(skip(overCap));
  const touchedPaths = [
    ...new Set(
      diff.flatMap((file) =>
        [file.oldPath, file.newPath].filter((path) => path !== null),
      ),
    ),
  ];
  const judge: Result<FindingsToJudge> =
    run.kind === "reply"
      ? {
          ok: true,
          value: {
            ask: await openFindings(deps.sql, run.changeRequestId),
            takenBack: [],
          },
        }
      : await findingsToJudge(deps.sql, context, run.changeRequestId, {
          refs: { headSha, baseSha: refs.base_sha },
          diffs: compared.value.diffs,
          touchedPaths,
          addsFile: scoped.value.some((file) => file.new_file),
        });
  if (!judge.ok) return leave(fail(judge.error));
  writeSnapshot(workspace.snapshot, {
    version: 1,
    changeRequest: {
      title: mergeRequest.value.title,
      description: mergeRequest.value.description ?? "",
      commits: snapshotCommits(
        compared.value.commits,
        scope.kind === "incremental" ? scope.reviewedCommitIds : undefined,
      ),
    },
    diff,
    threads: snapshotThreads(
      discussions.value,
      context.botUserId,
      askedNoteIds,
    ),
    openFindings: judge.value.ask,
    changedFiles: changedFiles(runConfig, filled.value),
    learnings: learnings.learnings,
    dismissedFindings: learnings.dismissedFindings,
    config: snapshotConfig(runConfig, touchedPaths),
  });
  return {
    ok: true,
    value: {
      workspace,
      headSha,
      targetBranch: scope.targetBranch,
      refs,
      diffs: compared.value.diffs,
      judge: judge.value,
      notices,
    },
  };
}
