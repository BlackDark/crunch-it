import {
  type AutoReviewSkip,
  accessLevels,
  approvalEnabled,
  learningsEnabled,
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
import { diffTooLarge, type GitlabResult } from "../forge/gitlab.ts";
import type {
  ClaimedRun,
  Lease,
  RunControl,
  RunExecution,
  RunOutcome,
} from "../scheduling/worker.ts";
import { diffCeilingNotice, engineCaps, spendingCap } from "./budgets.ts";
import { findingsToJudge } from "./findings-to-judge.ts";
import { fingerprintFindings } from "./fingerprint.ts";
import {
  type ForgeAccess,
  type ForgeContext,
  forgeContext,
} from "./forge-context.ts";
import {
  type PrepareDeps,
  prepareRun,
  type RunPreparation,
  replyTriggers,
} from "./prepare-run.ts";
import { readMergeRequest } from "./publish-review.ts";
import {
  publishPlan,
  type ReviewPolicy,
  type RunPlan,
  replyPlan,
  stageReview,
} from "./publish-run.ts";
import { reconcilePending } from "./reconcile.ts";
import { type ReviewScope, reviewScope } from "./review-scope.ts";
import { reviewerStateNotice } from "./reviewer-state.ts";
import { runCost } from "./run-cost.ts";
import {
  learningTarget,
  leftOutNotice,
  loadRunLearnings,
  noLearnings,
  type RunLearnings,
  withLearningsHash,
} from "./run-learnings.ts";
import {
  latestOverview,
  type RunFailure,
  syncRunHistory,
  updateStatusComment,
} from "./status-comment.ts";
import { syncThreads } from "./thread-state.ts";
import {
  clearTriggersAfter,
  markTriggersWorking,
} from "./trigger-reactions.ts";

export type ReviewExecutionDeps = Omit<EngineExecutionDeps, "prepare"> &
  Omit<PrepareDeps, "diffRefsRetryMs" | "budgets"> & {
    forge: ForgeAccess;
    host: RunConfigHost;
    diffRefsRetryMs?: number;
  };

type RunState = { notices: string[] };

async function publishStaged(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: ClaimedRun,
  plan: RunPlan | undefined,
  { lease, view }: { lease: Lease; view: RunState },
): Promise<RunOutcome> {
  if (!plan) return { state: "cancelled", stopReason: "cancelled" };
  const published = await publishPlan(deps, context, run, plan, lease);
  if (published.notice) view.notices.push(published.notice);
  return published.outcome;
}

const incompleteCohortsNotice = (count: number, total: number) =>
  `${count} of ${total} review cohorts hit their budget cap before finishing; some changes may not have been fully reviewed.`;

async function publish(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  configured: Configured,
  prepared: RunPreparation,
  run: ClaimedRun,
  report: RunReport,
  lease: Lease,
  control: RunControl,
  view: RunState,
): Promise<RunOutcome | undefined> {
  if (run.kind === "reply")
    return publishReplyRun(deps, context, run, report, {
      lease,
      control,
      view,
    });
  if (report.stopReason !== "completed") return undefined;
  if (report.verifyError !== undefined)
    view.notices.push(
      `Finding verification was skipped (${report.verifyError}); unverified Findings were published.`,
    );
  const incompleteCohorts =
    report.incompleteCohorts.length > 0
      ? {
          count: report.incompleteCohorts.length,
          total:
            report.incompleteCohorts[0]?.total ??
            report.incompleteCohorts.length,
        }
      : undefined;
  const policy =
    incompleteCohorts !== undefined && configured.policy !== undefined
      ? { ...configured.policy, mayApprove: false }
      : configured.policy;
  const findings = await fingerprintFindings(
    context,
    { headSha: prepared.headSha, baseSha: prepared.refs.base_sha },
    report.findings,
  );
  if (!findings.ok) return { state: "failed", error: findings.error };
  const plan = await control.startPublishing((tx) =>
    stageReview(tx, run, {
      headSha: prepared.headSha,
      targetBranch: prepared.targetBranch,
      diffs: prepared.diffs,
      judge: prepared.judge,
      policy,
      findings: findings.value,
      select: (fresh) => selectFindings(configured.runConfig.config, fresh),
      resolutions: report.resolutions,
      walkthrough: report.walkthrough,
      guide: report.guide,
      effortLabels: configured.runConfig.config.labels.effort,
      incompleteCohorts,
      learnings: {
        applied: report.appliedLearnings,
        proposals: report.proposals,
        offered: configured.learnings.dismissedFindings.map((f) => f.id),
      },
    }),
  );
  if (plan?.incompleteCohorts !== undefined)
    view.notices.push(
      incompleteCohortsNotice(
        plan.incompleteCohorts.count,
        plan.incompleteCohorts.total,
      ),
    );
  return publishStaged(deps, context, run, plan, { lease, view });
}

/**
 * Publishes the reply plan of a finished or capped reply Run; the plan keeps
 * the cap, so the Run ends `budget_exceeded` also when another pod resumes
 * its publishing.
 */
async function publishReplyRun(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: ClaimedRun,
  report: RunReport,
  {
    lease,
    control,
    view,
  }: { lease: Lease; control: RunControl; view: RunState },
): Promise<RunOutcome | undefined> {
  const triggered =
    report.stopReason === "budget_exceeded"
      ? (await replyTriggers(deps.sql, run.id)).discussionIds
      : [];
  const planned = replyPlan(report, triggered, context.botUsername);
  if (!planned) return undefined;
  const plan = await control.startPublishing(async () => planned);
  return publishStaged(deps, context, run, plan, { lease, view });
}

/**
 * Best effort: the replies are already posted, so neither a returned error
 * nor a throw from the cost read, the lock or the history query may change
 * the reply Run's outcome.
 */
async function syncReplyHistory(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: Parameters<typeof syncRunHistory>[2],
) {
  try {
    const synced = await syncRunHistory(
      deps.sql,
      context,
      run,
      await runCost(deps.sql, run),
    );
    if (!synced.ok) console.error(`status comment: ${synced.error}`);
  } catch (error) {
    console.error(`status comment: ${(error as Error).message}`);
  }
}

/** Derives the Status Comment's failure view from the Run's actual transition. */
function failureView(run: ClaimedRun, outcome: RunOutcome, cancelled: boolean) {
  if (outcome.state !== "failed") return {};
  if (cancelled) return { state: "cancelled" as const };
  const permanent = outcome.retry === "never" || run.attempt >= run.maxAttempts;
  const failure = {
    error: outcome.error ?? "unknown error",
    attempt: run.attempt,
    maxAttempts: run.maxAttempts,
    permanent,
  };
  return {
    failure,
    state: permanent ? "failed" : "retry_wait",
  };
}

async function updateStatus(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: ClaimedRun,
  current: { state: string; create: boolean; failure?: RunFailure },
  view: RunState,
): Promise<Result<{ written: boolean }>> {
  return updateStatusComment(deps.sql, context, {
    changeRequestId: run.changeRequestId,
    create: current.create,
    current: {
      id: run.id,
      kind: run.kind,
      state: current.state,
      headSha: run.headSha,
    },
    notices: view.notices,
    simulated: deps.simulated,
    cost: await runCost(deps.sql, run),
    failure: current.failure,
  });
}

type ActiveRun = {
  context: ForgeContext;
  configured: Configured;
  scope: ReviewScope;
  view: RunState;
  /** Set when preparing ended the Run without the engine. */
  stopped?: RunOutcome;
  /** What a reply Run answers. */
  triggers?: Awaited<ReturnType<typeof replyTriggers>>;
};

function preparer(deps: ReviewExecutionDeps, active: Map<number, ActiveRun>) {
  return async (run: ClaimedRun): Promise<Result<PreparedRun>> => {
    const entry = active.get(run.id);
    if (!entry)
      return { ok: false, error: `run ${run.id} has no Forge context` };
    const prepared = await prepareRun(
      {
        ...deps,
        budgets: deps.host.budgets,
        diffRefsRetryMs: deps.diffRefsRetryMs ?? 1000,
      },
      entry.context,
      run,
      entry.configured.runConfig,
      entry.scope,
      entry.configured.learnings,
      entry.triggers?.noteIds,
    );
    if (!prepared.ok) {
      const { error } = prepared;
      if (error.kind === "failed") return { ok: false, error: error.error };
      if (error.kind === "skipped") entry.view.notices.push(error.notice);
      entry.stopped = {
        state: error.kind === "skipped" ? "skipped" : "superseded",
        stopReason: error.stopReason,
      };
      return { ok: false, error: error.kind };
    }
    entry.view.notices.push(...prepared.value.notices);
    return {
      ok: true,
      value: {
        runDir: prepared.value.workspace.dir,
        caps: engineCaps(deps.host, run.kind, entry.context.baseUrl, {
          path: entry.context.projectPath,
          externalId: entry.context.projectId,
        }),
        discussionIds: entry.triggers?.discussionIds ?? [],
        webTools: entry.configured.runConfig.webTools,
        finish: (report, lease, control) =>
          publish(
            deps,
            entry.context,
            entry.configured,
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

type Configured = {
  runConfig: RunConfig;
  policy: ReviewPolicy;
  learnings: RunLearnings;
};

type AuthorSkip = "low_role_author";

/** A 404 from the member lookup means the user is not a member. */
async function memberLevel(
  context: ForgeContext,
  userId: number,
  who = `user ${userId}`,
): Promise<Result<number>> {
  const member = await context.forge.member(context.projectId, userId);
  if (member.ok) return { ok: true, value: member.value.access_level };
  if (member.status === 404) return { ok: true, value: 0 };
  return { ok: false, error: `reading ${who}'s role: ${member.error}` };
}

async function authorIsDeveloper(
  context: ForgeContext,
  authorId: number,
): Promise<Result<boolean>> {
  const level = await memberLevel(context, authorId, "the author");
  if (!level.ok) return level;
  return { ok: true, value: level.value >= accessLevels.developer };
}

/**
 * Resolves the Run's config and stores its hash, then applies the auto-review
 * filters, which never stop an explicit Run, and decides the Verdict policy:
 * approval never applies to forks or authors below Developer (ADR 0002).
 */
async function configureRun(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: ClaimedRun,
  signal: AbortSignal,
): Promise<
  Result<{ configured: Configured; skip?: AutoReviewSkip | AuthorSkip }>
> {
  const mergeRequest = await context.forge.mergeRequest(
    context.projectId,
    context.iid,
  );
  if (!mergeRequest.ok) return mergeRequest;
  // Webhooks name the author only when the author sent them (issue #87).
  await deps.sql`
    update change_request set author_username = ${mergeRequest.value.author.username}
    where id = ${run.changeRequestId}
      and author_username is distinct from ${mergeRequest.value.author.username}`;
  const resolved = await resolveRunConfig(
    { host: deps.host, access: deps.forge, signal },
    context,
    mergeRequest.value,
    run.overrides,
  );
  if (!resolved.ok) return resolved;
  const fork =
    mergeRequest.value.source_project_id !==
    mergeRequest.value.target_project_id;
  const learnings = learningsEnabled(resolved.value.config, deps.host)
    ? await loadRunLearnings(deps.sql, {
        target: await learningTarget(deps.sql, context),
        caps: deps.host.learningCaps,
        changeRequestId: run.changeRequestId,
        offerDismissed: run.kind !== "reply" && !fork,
        roleOf: (userId) => memberLevel(context, userId),
      })
    : { ok: true as const, value: noLearnings };
  if (!learnings.ok) return learnings;
  const runConfig = {
    ...resolved.value,
    hash: withLearningsHash(resolved.value.hash, learnings.value.learnings),
    notices:
      learnings.value.leftOut > 0
        ? [...resolved.value.notices, leftOutNotice(learnings.value.leftOut)]
        : resolved.value.notices,
  };
  await deps.sql`update run set config_hash = ${runConfig.hash} where id = ${run.id}`;
  const skip = run.explicit
    ? undefined
    : skipsAutomaticRun(runConfig.config, {
        author: mergeRequest.value.author.username,
        labels: mergeRequest.value.labels,
      });
  if (skip)
    return {
      ok: true,
      value: {
        configured: { runConfig, policy: undefined, learnings: noLearnings },
        skip,
      },
    };
  const approval =
    approvalEnabled(runConfig.config, deps.host) &&
    !runConfig.commentOnly &&
    !fork;
  const developer =
    run.explicit && !approval
      ? { ok: true as const, value: false }
      : await authorIsDeveloper(context, mergeRequest.value.author.id);
  if (!developer.ok) return developer;
  const policy: ReviewPolicy = runConfig.commentOnly
    ? undefined
    : {
        requestChangesAt: runConfig.config.review.requestChangesAt,
        canRequestChanges: context.capabilities.requestChanges,
        mayApprove: approval && developer.value,
      };
  return {
    ok: true,
    value: {
      configured: { runConfig, policy, learnings: learnings.value },
      skip: run.explicit || developer.value ? undefined : "low_role_author",
    },
  };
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
  if (plan.kind === "review" && plan.incompleteCohorts !== undefined)
    view.notices.push(
      incompleteCohortsNotice(
        plan.incompleteCohorts.count,
        plan.incompleteCohorts.total,
      ),
    );
  const published = await publishPlan(deps, context, run, plan, lease);
  if (published.notice) view.notices.push(published.notice);
  return { outcome: published.outcome, writeStatus: plan.kind === "review" };
}

const failed = (error: string): RunOutcome => ({ state: "failed", error });

/**
 * Publishes a Review without the engine: no new Findings, only those settled
 * whose file the merge request no longer changes, the Verdict from the open
 * ones and the reviewer state.
 */
async function reevaluate(
  deps: ReviewExecutionDeps,
  context: ForgeContext,
  run: ClaimedRun,
  running: { lease: Lease; control: RunControl; view: RunState },
  input: {
    scope: Extract<ReviewScope, { kind: "unchanged" }>;
    policy: ReviewPolicy;
  },
): Promise<RunOutcome> {
  const { lease, control, view } = running;
  const { change, headSha } = input.scope;
  const judge = change
    ? await findingsToJudge(deps.sql, context, run.changeRequestId, {
        refs: { headSha, baseSha: change.baseSha },
        diffs: change.diffs,
        touchedPaths: [],
        addsFile: false,
      })
    : { ok: true as const, value: { ask: [], takenBack: [] } };
  if (!judge.ok) return failed(judge.error);
  const kept = await latestOverview(deps.sql, run.changeRequestId);
  const plan = await control.startPublishing((tx) =>
    stageReview(tx, run, {
      headSha,
      targetBranch: input.scope.targetBranch,
      diffs: [],
      judge: judge.value,
      policy: input.policy,
      findings: [],
      select: (findings) => findings,
      resolutions: [],
      walkthrough: kept.walkthrough,
      guide: kept.guide,
      effortLabels: false,
    }),
  );
  return publishStaged(deps, context, run, plan, { lease, view });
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
  const { runConfig } = configured.value.configured;
  const replies = run.kind === "reply";
  const writeStatus = !replies;
  view.notices.push(...runConfig.notices);
  const capped = await spendingCap(deps.sql, deps.host, {
    id: run.id,
    changeRequestId: run.changeRequestId,
    projectRowId: context.projectRowId,
    baseUrl: context.baseUrl,
    projectPath: context.projectPath,
    projectExternalId: context.projectId,
  });
  if (!capped.ok) return early({ state: "failed", error: capped.error });
  if (capped.value) {
    view.notices.push(capped.value.notice);
    const skipped = { state: "skipped", stopReason: capped.value.stopReason };
    const written = await updateStatus(
      deps,
      context,
      run,
      { state: skipped.state, create: true },
      view,
    );
    if (!written.ok) console.error(`status comment: ${written.error}`);
    return early({ state: "skipped", stopReason: capped.value.stopReason });
  }
  if (!replies) {
    const downgraded = await reviewerStateNotice(
      deps.sql,
      context,
      run.changeRequestId,
    );
    if (!downgraded.ok)
      return early({ state: "failed", error: downgraded.error });
    if (downgraded.value) view.notices.push(downgraded.value);
  }
  if (writeStatus) {
    const started = await updateStatus(
      deps,
      context,
      run,
      { state: "running", create: true },
      view,
    );
    if (!started.ok) return early({ state: "failed", error: started.error });
  }
  const head = await readMergeRequest(context, deps.diffRefsRetryMs ?? 1000);
  if (!head.ok) return { outcome: failed(head.error), writeStatus };
  const current = {
    sha: head.value.sha,
    targetBranch: head.value.target_branch,
    baseSha: head.value.diff_refs.base_sha,
  };
  const scope: GitlabResult<ReviewScope> = replies
    ? {
        ok: true,
        value: {
          kind: "full",
          headSha: current.sha,
          targetBranch: current.targetBranch,
        },
      }
    : await reviewScope(
        deps.sql,
        context,
        run,
        current,
        deps.host.budgets.rawDiffMaxBytes,
      );
  if (!scope.ok && scope.status === diffTooLarge) {
    const skipped = diffCeilingNotice(deps.host.budgets);
    view.notices.push(skipped.notice);
    return {
      outcome: { state: "skipped", stopReason: skipped.stopReason },
      writeStatus,
    };
  }
  if (!scope.ok) return { outcome: failed(scope.error), writeStatus };
  if ("notice" in scope.value && scope.value.notice)
    view.notices.push(scope.value.notice);
  if (scope.value.kind === "unchanged")
    return {
      outcome: await reevaluate(deps, context, run, running, {
        scope: scope.value,
        policy: configured.value.configured.policy,
      }),
      writeStatus: true,
    };
  const entry: ActiveRun = {
    context,
    configured: configured.value.configured,
    scope: scope.value,
    view,
    ...(replies && { triggers: await replyTriggers(deps.sql, run.id) }),
  };
  active.set(run.id, entry);
  try {
    const ran = await engine(run, lease, control);
    return {
      outcome: entry.stopped ?? ran,
      writeStatus,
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
  const engine = engineExecution({
    ...deps,
    maxCostUsd: deps.host.budgets.maxCostUsd,
    prepare: preparer(deps, active),
  });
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
      if (run.state !== "publishing") {
        const synced = await syncThreads(
          deps.sql,
          context.value,
          run.changeRequestId,
        );
        if (!synced.ok)
          return { state: "failed", error: `thread state: ${synced.error}` };
      }
      const view: RunState = { notices: [] };
      await markTriggersWorking(deps.sql, context.value, run.id);
      let executed: Executed;
      try {
        executed =
          run.state === "publishing"
            ? await resume(deps, context.value, run, lease, view)
            : await review(deps, engine.value, active, context.value, run, {
                lease,
                control,
                view,
              });
      } finally {
        await clearTriggersAfter(deps.sql, deps.forge, run, lease.signal);
      }
      const cancelled =
        control.signal.aborted && control.signal.reason === "cancelled";
      const { failure, state } = failureView(run, executed.outcome, cancelled);
      const closing = await forgeContext(
        deps.sql,
        deps.forge,
        run.changeRequestId,
        lease.signal,
      );
      if (!executed.writeStatus) {
        if (run.kind === "reply" && closing.ok && !lease.signal.aborted)
          await syncReplyHistory(
            deps,
            {
              ...closing.value,
              statusCommentId: context.value.statusCommentId,
            },
            { ...run, state: state ?? executed.outcome.state },
          );
        return executed.outcome;
      }
      if (closing.ok && !lease.signal.aborted) {
        const ended = await updateStatus(
          deps,
          { ...closing.value, statusCommentId: context.value.statusCommentId },
          run,
          { state: state ?? executed.outcome.state, create: false, failure },
          view,
        );
        if (!ended.ok) console.error(`status comment: ${ended.error}`);
        else if (executed.outcome.state === "failed" && ended.value.written)
          return { ...executed.outcome, statusWritten: true };
      }
      return executed.outcome;
    },
  };
}
