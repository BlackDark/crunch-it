import type { Sql } from "../db/client.ts";
import type { RunExecution, RunNotice } from "../scheduling/worker.ts";
import {
  type ForgeAccess,
  type ForgeContext,
  forgeContext,
} from "./forge-context.ts";
import { reconcilePending } from "./reconcile.ts";
import { runCost } from "./run-cost.ts";
import { latestWalkthrough, updateStatusComment } from "./status-comment.ts";
import { clearTriggersWorking } from "./trigger-reactions.ts";

export type NoticeDeps = { sql: Sql; forge: ForgeAccess; simulated: boolean };

const forgeTimeoutMs = 30_000;

const authorisedHeadMovedNotice =
  "New commits arrived after the command that authorised this Run, so they were not reviewed. They need a new command from a Developer.";

async function editStatus(
  deps: NoticeDeps,
  context: ForgeContext,
  run: { id: number; changeRequestId: number },
  state: string,
  noticed: { create: boolean; notices: string[] } = {
    create: false,
    notices: [],
  },
) {
  const [row] = await deps.sql<{ kind: string; headSha: string | null }[]>`
    select kind, head_sha as "headSha" from run where id = ${run.id}`;
  return updateStatusComment(deps.sql, context, {
    changeRequestId: run.changeRequestId,
    create: noticed.create,
    current: {
      id: run.id,
      kind: row?.kind ?? "review",
      state,
      headSha: row?.headSha ?? null,
    },
    walkthrough: await latestWalkthrough(deps.sql, run.changeRequestId),
    notices: noticed.notices,
    cost: await runCost(deps.sql, run),
    simulated: deps.simulated,
  });
}

/**
 * The worker's hook for a Run that waits to retry or failed for good outside
 * its own execution: settles pending Findings and edits an existing Status
 * Comment, best effort, never creating one. A Run skipped because its
 * authorised head moved is a noticed skip, which may create it.
 */
export function runNotices(deps: NoticeDeps) {
  return async (notice: RunNotice) => {
    const context = await forgeContext(
      deps.sql,
      deps.forge,
      notice.changeRequestId,
      AbortSignal.timeout(forgeTimeoutMs),
    );
    if (!context.ok) throw new Error(context.error);
    const reconciled = await reconcilePending(
      deps.sql,
      context.value,
      notice.changeRequestId,
    );
    if (!reconciled.ok) console.error(`pending Findings: ${reconciled.error}`);
    await clearTriggersWorking(deps.sql, context.value, notice.runId);
    const skipped = notice.state === "skipped";
    const edited = await editStatus(
      deps,
      context.value,
      { id: notice.runId, changeRequestId: notice.changeRequestId },
      notice.state,
      {
        create: skipped,
        notices: skipped ? [authorisedHeadMovedNotice] : [],
      },
    );
    if (!edited.ok) throw new Error(edited.error);
  };
}

const finalStates = new Set(["merged", "closed"]);

/**
 * The `cleanup` Run after a merge or close: settles pending Findings, deletes
 * the Bot User's leftover draft notes and edits an existing Status Comment to
 * its final state.
 */
export function cleanupExecution(deps: NoticeDeps): RunExecution {
  return async (run, lease, control) => {
    const opened = await forgeContext(
      deps.sql,
      deps.forge,
      run.changeRequestId,
      control.signal,
    );
    if (!opened.ok) return { state: "failed", error: opened.error };
    const context = opened.value;
    const { forge, projectId, iid } = context;
    const reconciled = await reconcilePending(
      deps.sql,
      context,
      run.changeRequestId,
    );
    if (!reconciled.ok) return { state: "failed", error: reconciled.error };
    const drafts = await forge.draftNotes(projectId, iid);
    if (!drafts.ok) return { state: "failed", error: drafts.error };
    for (const draft of drafts.value) {
      if (draft.author_id !== context.botUserId) continue;
      if (!(await lease.verify()))
        return { state: "failed", error: "lease lost" };
      const deleted = await forge.deleteDraftNote(projectId, iid, draft.id);
      if (!deleted.ok && deleted.status !== 404)
        return { state: "failed", error: deleted.error };
    }
    const mergeRequest = await forge.mergeRequest(projectId, iid);
    if (!mergeRequest.ok) return { state: "failed", error: mergeRequest.error };
    const state = mergeRequest.value.state;
    if (!(await lease.verify()))
      return { state: "failed", error: "lease lost" };
    const edited = await editStatus(
      deps,
      context,
      run,
      finalStates.has(state) ? state : "completed",
    );
    if (!edited.ok) return { state: "failed", error: edited.error };
    return { state: "completed" };
  };
}
