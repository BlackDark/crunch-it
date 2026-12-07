import type { Finding, Resolution as Resolved } from "@crunch-it/core";
import type postgres from "postgres";
import type { Sql } from "../db/client.ts";
import type { GitlabResult, ReviewerState } from "../forge/gitlab.ts";
import type { ClaimedRun, Lease, RunOutcome } from "../scheduling/worker.ts";
import type { ForgeContext } from "./forge-context.ts";
import { publishReplies, type Reply } from "./publish-replies.ts";
import {
  type PlannedFinding,
  publishReview,
  type Resolution,
  type ReviewPlan,
  resolveFixed,
} from "./publish-review.ts";
import { recordThreads } from "./reconcile.ts";

export type ReviewRunPlan = ReviewPlan & {
  kind: "review";
  walkthrough: string | null;
  resolve: Resolution[];
};
export type ReplyRunPlan = { kind: "reply"; replies: Reply[] };
/** What a Run in `publishing` stores, so another pod can resume it. */
export type RunPlan = ReviewRunPlan | ReplyRunPlan;

export type Published = { outcome: RunOutcome; notice?: string };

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

export type ReviewInput = {
  headSha: string;
  diffs: ReviewPlan["diffs"];
  commentOnly: boolean;
  findings: Finding[];
  resolutions: Resolved[];
  walkthrough: string | undefined;
};

/** Inserts the plan's Findings as `pending` inside the move to `publishing`. */
export async function stageReview(
  tx: postgres.TransactionSql,
  run: ClaimedRun,
  input: ReviewInput,
): Promise<ReviewRunPlan> {
  const { headSha } = input;
  const findings: PlannedFinding[] = [];
  for (const finding of input.findings) {
    const [row] = await tx<{ id: string }[]>`
      insert into finding (change_request_id, first_run_id, severity, category,
        message, suggestion, path, start_line, end_line, side, last_seen_head_sha)
      values (${run.changeRequestId}, ${run.id}, ${finding.severity},
        ${finding.category}, ${finding.message}, ${finding.suggestion ?? null},
        ${finding.path}, ${finding.startLine}, ${finding.endLine},
        ${finding.side}, ${headSha})
      returning id`;
    findings.push({ id: String(row?.id), finding });
  }
  const fixedIds = input.resolutions
    .filter((r) => r.status === "fixed" && /^\d+$/.test(r.findingId))
    .map((r) => r.findingId);
  const resolve = await tx<Resolution[]>`
    select id::text as "findingId", discussion_id as "discussionId"
    from finding
    where change_request_id = ${run.changeRequestId} and state = 'open'
      and discussion_id is not null and id = any(${fixedIds}::bigint[])
    order by id`;
  return {
    kind: "review",
    headSha,
    diffs: input.diffs,
    reviewerState: reviewerState(input.findings, input.commentOnly),
    walkthrough: input.walkthrough ?? null,
    findings,
    resolve: [...resolve],
  };
}

const isTransient = (status: number) =>
  status === 0 || status === 429 || status >= 500;

function failure(error: { error: string; status: number }): Published {
  return {
    outcome: isTransient(error.status)
      ? { state: "publish_retry", error: error.error }
      : { state: "failed", error: error.error },
  };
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

export type PublishRunDeps = { sql: Sql; diffRefsRetryMs?: number };

async function publishReviewPlan(
  deps: PublishRunDeps,
  context: ForgeContext,
  run: ClaimedRun,
  plan: ReviewRunPlan,
  lease: Lease,
): Promise<Published> {
  const { sql } = deps;
  const [row] = await sql<{ bulkPublished: boolean }[]>`
    select bulk_published_at is not null as "bulkPublished"
    from run where id = ${run.id}`;
  const published = await publishReview(
    { ...context, positionlessDrafts: context.capabilities.positionlessDrafts },
    plan,
    {
      verify: () => lease.verify(),
      bulkPublished: async () => {
        await sql`update run set bulk_published_at = now() where id = ${run.id}`;
      },
      diffRefsRetryMs: deps.diffRefsRetryMs,
    },
    row?.bulkPublished === true,
  );
  if (!published.ok) return failure(published);
  const ids = plan.findings.map((f) => f.id);
  if (published.value.state === "superseded") {
    await recordThreads(sql, ids, new Map());
    return { outcome: { state: "superseded" } };
  }
  await recordThreads(sql, ids, published.value.threads);
  const resolved = await resolveFixed(context, plan.resolve, {
    verify: () => lease.verify(),
    fixed: async (findingId) => {
      await sql`
        update finding set state = 'fixed'
        where id = ${findingId} and state = 'open'`;
    },
  });
  if (!resolved.ok) return failure(resolved);
  return {
    outcome: { state: "completed" },
    notice: plan.reviewerState ? await reviewerNotice(context) : undefined,
  };
}

/** Publishing steps 1 to 9 for a fresh or a resumed Run. */
export async function publishPlan(
  deps: PublishRunDeps,
  context: ForgeContext,
  run: ClaimedRun,
  plan: RunPlan,
  lease: Lease,
): Promise<Published> {
  if (plan.kind === "review")
    return publishReviewPlan(deps, context, run, plan, lease);
  const posted: GitlabResult<void> = await publishReplies(
    context,
    run.id,
    plan.replies,
    () => lease.verify(),
  );
  return posted.ok ? { outcome: { state: "completed" } } : failure(posted);
}
