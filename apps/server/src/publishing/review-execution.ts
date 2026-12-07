import {
  type Result,
  selectFindings,
  skipsAutomaticRun,
} from "@crunch-it/core";
import {
  type RunConfig,
  type RunConfigHost,
  resolveRunConfig,
} from "../config/run-config.ts";
import type { RunReport } from "../engine/client.ts";
import {
  type EngineExecutionDeps,
  engineExecution,
  type PreparedRun,
} from "../engine/execution.ts";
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
import { publishPlan, type RunPlan, stageReview } from "./publish-run.ts";
import { reconcilePending } from "./reconcile.ts";
import { runCost } from "./run-cost.ts";
import { type RunFailure, updateStatusComment } from "./status-comment.ts";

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

async function publish(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  runConfig: RunConfig,
  prepared: RunPreparation,
  run: ClaimedRun,
  report: RunReport,
  lease: Lease,
  control: RunControl,
  view: RunState,
): Promise<RunOutcome | undefined> {
  view.walkthrough = report.walkthrough;
  if (report.stopReason !== "completed") return undefined;
  if (run.kind === "reply" && report.replies.length === 0) return undefined;
  const plan: RunPlan | undefined =
    run.kind === "reply"
      ? await control.startPublishing(async () => ({
          kind: "reply" as const,
          replies: report.replies,
        }))
      : await control.startPublishing((tx) =>
          stageReview(tx, run, {
            headSha: prepared.headSha,
            diffs: prepared.diffs,
            commentOnly: runConfig.commentOnly,
            findings: selectFindings(runConfig.config, report.findings),
            resolutions: report.resolutions,
            walkthrough: report.walkthrough,
          }),
        );
  if (!plan) return { state: "cancelled", stopReason: "cancelled" };
  const published = await publishPlan(deps, context, run, plan, lease);
  if (published.notice) view.notices.push(published.notice);
  return published.outcome;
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
  return updateStatusComment(deps.sql, context, {
    changeRequestId: run.changeRequestId,
    create: current.create,
    current: {
      id: run.id,
      kind: run.kind,
      state: current.state,
      headSha: run.headSha,
    },
    walkthrough: view.walkthrough,
    notices: view.notices,
    simulated: deps.simulated,
    cost: await runCost(deps.sql, run),
    failure: current.failure,
  });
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
        webTools: entry.runConfig.webTools,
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

type Executed = { outcome: RunOutcome; writeStatus: boolean };

async function resume(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: ClaimedRun,
  lease: Lease,
  view: RunState,
): Promise<Executed> {
  const plan = run.plan as RunPlan;
  if (plan.kind === "review") view.walkthrough = plan.walkthrough ?? undefined;
  const published = await publishPlan(deps, context, run, plan, lease);
  if (published.notice) view.notices.push(published.notice);
  return { outcome: published.outcome, writeStatus: true };
}

async function review(
  deps: ReviewExecutionDeps,
  engine: RunExecution,
  active: Map<number, ActiveRun>,
  context: ForgeContext,
  run: ClaimedRun,
  running: { lease: Lease; control: RunControl; view: RunState },
): Promise<Executed> {
  const { lease, control, view } = running;
  const early = (outcome: RunOutcome) => ({ outcome, writeStatus: false });
  const configured = await configureRun(deps, context, run, control.signal);
  if (!configured.ok)
    return early({ state: "failed", error: configured.error });
  if (configured.value.skip)
    return early({ state: "skipped", stopReason: configured.value.skip });
  view.notices.push(...configured.value.runConfig.notices);
  const entry: ActiveRun = {
    context,
    runConfig: configured.value.runConfig,
    view,
    superseded: false,
  };
  const started = await updateStatus(
    deps,
    context,
    run,
    { state: "running", create: true },
    view,
  );
  if (!started.ok) return early({ state: "failed", error: started.error });
  active.set(run.id, entry);
  try {
    const ran = await engine(run, lease, control);
    return {
      outcome: entry.superseded ? { state: "superseded" } : ran,
      writeStatus: true,
    };
  } finally {
    active.delete(run.id);
  }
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
      const context = await forgeContext(
        deps.sql,
        deps.forge,
        run.changeRequestId,
        control.signal,
      );
      if (!context.ok) return { state: "failed", error: context.error };
      const reconciled = await reconcilePending(
        deps.sql,
        context.value,
        run.changeRequestId,
      );
      if (!reconciled.ok)
        return {
          state: "failed",
          error: `pending Findings: ${reconciled.error}`,
        };
      const view: RunState = { notices: [] };
      const executed =
        run.state === "publishing"
          ? await resume(deps, context.value, run, lease, view)
          : await review(deps, engine.value, active, context.value, run, {
              lease,
              control,
              view,
            });
      if (!executed.writeStatus) return executed.outcome;
      const closing = await forgeContext(
        deps.sql,
        deps.forge,
        run.changeRequestId,
        lease.signal,
      );
      if (closing.ok && !lease.signal.aborted) {
        const { failure, state } = failureView(run, executed.outcome);
        const ended = await updateStatus(
          deps,
          { ...closing.value, statusCommentId: context.value.statusCommentId },
          run,
          { state: state ?? executed.outcome.state, create: false, failure },
          view,
        );
        if (!ended.ok) console.error(`status comment: ${ended.error}`);
      }
      return executed.outcome;
    },
  };
}
