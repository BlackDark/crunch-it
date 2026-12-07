import {
  type Finding,
  type Result,
  selectFindings,
  skipsAutomaticRun,
} from "@crunch-it/core";
import {
  type RunConfig,
  type RunConfigHost,
  resolveRunConfig,
} from "../config/run-config.ts";
import type { Sql } from "../db/client.ts";
import type { RunReport } from "../engine/client.ts";
import {
  type EngineExecutionDeps,
  engineExecution,
  type PreparedRun,
} from "../engine/execution.ts";
import type { ReviewerState } from "../forge/gitlab.ts";
import type {
  ClaimedRun,
  Lease,
  RunControl,
  RunExecution,
  RunOutcome,
} from "../scheduling/worker.ts";
import {
  type ForgeAccess,
  type ForgeContext,
  forgeContext,
} from "./forge-context.ts";
import {
  type PrepareDeps,
  prepareRun,
  type RunPreparation,
} from "./prepare-run.ts";
import {
  type PlannedFinding,
  publishReview,
  type Thread,
} from "./publish-review.ts";
import { runCost, runTotals } from "./run-cost.ts";
import {
  type RunFailure,
  type RunLine,
  renderStatus,
  writeStatusComment,
} from "./status-comment.ts";

export type ReviewExecutionDeps = Omit<EngineExecutionDeps, "prepare"> &
  Omit<PrepareDeps, "diffRefsRetryMs"> & {
    forge: ForgeAccess;
    host: RunConfigHost;
    diffRefsRetryMs?: number;
  };

type RunState = {
  walkthrough?: string;
  notices: string[];
};

const blocking = new Set<Finding["severity"]>(["critical", "high"]);

function reviewerState(
  findings: Finding[],
  commentOnly: boolean,
): ReviewerState | undefined {
  if (commentOnly) return undefined;
  return findings.some((f) => blocking.has(f.severity))
    ? "requested_changes"
    : "reviewed";
}

async function insertPending(
  sql: Sql,
  run: ClaimedRun,
  headSha: string,
  findings: Finding[],
): Promise<PlannedFinding[]> {
  return sql.begin(async (tx) => {
    const planned: PlannedFinding[] = [];
    for (const finding of findings) {
      const [row] = await tx<{ id: string }[]>`
        insert into finding (change_request_id, first_run_id, severity, category,
          message, suggestion, path, start_line, end_line, side, last_seen_head_sha)
        values (${run.changeRequestId}, ${run.id}, ${finding.severity},
          ${finding.category}, ${finding.message}, ${finding.suggestion ?? null},
          ${finding.path}, ${finding.startLine}, ${finding.endLine},
          ${finding.side}, ${headSha})
        returning id`;
      planned.push({ id: String(row?.id), finding });
    }
    return planned;
  });
}

const isTransient = (status: number) =>
  status === 0 || status === 429 || status >= 500;

async function recordThreads(
  sql: Sql,
  findings: PlannedFinding[],
  threads: Map<string, Thread>,
) {
  await sql.begin(async (tx) => {
    for (const { id } of findings) {
      const thread = threads.get(id);
      if (thread)
        await tx`
          update finding set state = 'open', discussion_id = ${thread.discussionId},
            note_id = ${thread.noteId}
          where id = ${id}`;
      else await tx`delete from finding where id = ${id} and state = 'pending'`;
    }
  });
}

async function reviewerNotice(context: ForgeContext) {
  const reviewers = await context.forge.reviewers(
    context.projectId,
    context.iid,
  );
  if (
    !reviewers.ok ||
    reviewers.value.some((r) => r.user.id === context.botUserId)
  )
    return undefined;
  return context.capabilities.tier === "premium" ||
    context.capabilities.tier === "ultimate"
    ? "The Bot User is not a reviewer, so the Review carries no reviewer state."
    : "A human reviewer holds the only reviewer slot, so the Review carries no reviewer state.";
}

async function publish(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  runConfig: RunConfig,
  prepared: RunPreparation,
  run: ClaimedRun,
  report: RunReport,
  lease: Lease,
  control: RunControl,
  state: RunState,
): Promise<RunOutcome | undefined> {
  state.walkthrough = report.walkthrough;
  if (report.stopReason !== "completed" || run.kind === "reply")
    return undefined;
  const selected = selectFindings(runConfig.config, report.findings);
  const findings = await insertPending(
    deps.sql,
    run,
    prepared.headSha,
    selected,
  );
  const plan = {
    headSha: prepared.headSha,
    diffs: prepared.diffs,
    reviewerState: reviewerState(selected, runConfig.commentOnly),
    walkthrough: report.walkthrough ?? null,
    findings,
  };
  if (!(await control.startPublishing(plan))) {
    await recordThreads(deps.sql, findings, new Map());
    return { state: "cancelled", stopReason: "cancelled" };
  }
  const published = await publishReview(
    { ...context, positionlessDrafts: context.capabilities.positionlessDrafts },
    plan,
    {
      verify: () => lease.verify(),
      bulkPublished: async () => {
        await deps.sql`update run set bulk_published_at = now() where id = ${run.id}`;
      },
      diffRefsRetryMs: deps.diffRefsRetryMs,
    },
  );
  if (!published.ok)
    return isTransient(published.status)
      ? { state: "publish_retry", error: published.error }
      : { state: "failed", error: published.error };
  const threads =
    published.value.state === "published" ? published.value.threads : new Map();
  await recordThreads(deps.sql, findings, threads);
  if (published.value.state === "superseded") return { state: "superseded" };
  const notice = plan.reviewerState && (await reviewerNotice(context));
  if (notice) state.notices.push(notice);
  return { state: "completed" };
}

async function history(sql: Sql, run: ClaimedRun): Promise<RunLine[]> {
  const rows = await sql<
    { id: string; kind: string; state: string; headSha: string | null }[]
  >`
    select id, kind, state, head_sha as "headSha" from run
    where change_request_id = ${run.changeRequestId} and id <> ${run.id}
      and state not in ('queued', 'skipped')
    order by id desc limit 5`;
  const totals = await runTotals(
    sql,
    rows.map((row) => Number(row.id)),
  );
  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    totals: totals.get(Number(row.id)),
  }));
}

/** A failure that is not the last attempt goes to retry_wait. */
function failureView(run: ClaimedRun, outcome: RunOutcome) {
  if (outcome.state !== "failed") return {};
  const failure = {
    error: outcome.error ?? "unknown error",
    attempt: run.attempt,
    maxAttempts: run.maxAttempts,
  };
  return {
    failure,
    state: failure.attempt < failure.maxAttempts ? "retry_wait" : "failed",
  };
}

async function updateStatus(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: ClaimedRun,
  current: { state: string; create: boolean; failure?: RunFailure },
  view: RunState,
): Promise<Result<void>> {
  const written = await writeStatusComment(context, {
    knownId: context.statusCommentId,
    create: current.create,
    body: renderStatus({
      current: {
        id: run.id,
        kind: run.kind,
        state: current.state,
        headSha: run.headSha,
      },
      history: await history(deps.sql, run),
      walkthrough: view.walkthrough,
      notices: view.notices,
      simulated: deps.simulated,
      cost: await runCost(deps.sql, run),
      failure: current.failure,
    }),
  });
  if (!written.ok) return written;
  if (
    written.value !== undefined &&
    written.value !== context.statusCommentId
  ) {
    context.statusCommentId = written.value;
    await deps.sql`
      update change_request set status_comment_id = ${written.value}
      where id = ${run.changeRequestId}`;
  }
  return { ok: true, value: undefined };
}

type ActiveRun = {
  context: ForgeContext;
  runConfig: RunConfig;
  view: RunState;
  superseded: boolean;
};

function preparer(deps: ReviewExecutionDeps, active: Map<number, ActiveRun>) {
  return async (run: ClaimedRun): Promise<Result<PreparedRun>> => {
    const entry = active.get(run.id);
    if (!entry)
      return { ok: false, error: `run ${run.id} has no Forge context` };
    const prepared = await prepareRun(
      { ...deps, diffRefsRetryMs: deps.diffRefsRetryMs ?? 1000 },
      entry.context,
      run,
      entry.runConfig,
    );
    if (!prepared.ok) {
      entry.superseded = prepared.error.kind === "superseded";
      return {
        ok: false,
        error:
          prepared.error.kind === "failed"
            ? prepared.error.error
            : "superseded",
      };
    }
    return {
      ok: true,
      value: {
        runDir: prepared.value.workspace.dir,
        discussionIds: [],
        finish: (report, lease, control) =>
          publish(
            deps,
            entry.context,
            entry.runConfig,
            prepared.value,
            run,
            report,
            lease,
            control,
            entry.view,
          ),
        release: () => prepared.value.workspace.release(),
      },
    };
  };
}

/**
 * Resolves the Run's config and stores its hash, then applies the auto-review
 * filters, which never stop an explicit Run.
 */
async function configureRun(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: ClaimedRun,
  signal: AbortSignal,
) {
  const mergeRequest = await context.forge.mergeRequest(
    context.projectId,
    context.iid,
  );
  if (!mergeRequest.ok) return mergeRequest;
  const resolved = await resolveRunConfig(
    { host: deps.host, access: deps.forge, signal },
    context,
    mergeRequest.value,
  );
  if (!resolved.ok) return resolved;
  await deps.sql`update run set config_hash = ${resolved.value.hash} where id = ${run.id}`;
  const skip = run.explicit
    ? undefined
    : skipsAutomaticRun(resolved.value.config, {
        author: mergeRequest.value.author.username,
        labels: mergeRequest.value.labels,
      });
  return { ok: true as const, value: { runConfig: resolved.value, skip } };
}

/**
 * Runs a review with the engine and publishes it on GitLab, with the Status
 * Comment written when the Run starts and when it ends. The worker calls it
 * only after the silent-skip checks passed.
 */
export function reviewExecution(
  deps: ReviewExecutionDeps,
): Result<RunExecution> {
  const active = new Map<number, ActiveRun>();
  const engine = engineExecution({ ...deps, prepare: preparer(deps, active) });
  if (!engine.ok) return engine;
  return {
    ok: true,
    value: async (run, lease, control) => {
      if (run.state === "publishing")
        return {
          state: "failed",
          error: "resuming a publishing Run from its plan is not supported yet",
        };
      const context = await forgeContext(
        deps.sql,
        deps.forge,
        run.changeRequestId,
        control.signal,
      );
      if (!context.ok) return { state: "failed", error: context.error };
      const configured = await configureRun(
        deps,
        context.value,
        run,
        control.signal,
      );
      if (!configured.ok) return { state: "failed", error: configured.error };
      if (configured.value.skip)
        return { state: "skipped", stopReason: configured.value.skip };
      const entry: ActiveRun = {
        context: context.value,
        runConfig: configured.value.runConfig,
        view: { notices: [...configured.value.runConfig.notices] },
        superseded: false,
      };
      const started = await updateStatus(
        deps,
        entry.context,
        run,
        { state: "running", create: true },
        entry.view,
      );
      if (!started.ok) return { state: "failed", error: started.error };
      active.set(run.id, entry);
      let outcome: RunOutcome;
      try {
        const ran = await engine.value(run, lease, control);
        outcome = entry.superseded ? { state: "superseded" } : ran;
      } finally {
        active.delete(run.id);
      }
      const closing = await forgeContext(
        deps.sql,
        deps.forge,
        run.changeRequestId,
        lease.signal,
      );
      if (closing.ok && !lease.signal.aborted) {
        const { failure, state } = failureView(run, outcome);
        const ended = await updateStatus(
          deps,
          { ...closing.value, statusCommentId: entry.context.statusCommentId },
          run,
          { state: state ?? outcome.state, create: false, failure },
          entry.view,
        );
        if (!ended.ok) console.error(`status comment: ${ended.error}`);
      }
      return outcome;
    },
  };
}
