import type { Finding, Resolution as Resolved } from "@crunch-it/core";
import type postgres from "postgres";
import type { Sql } from "../db/client.ts";
import type { GitlabResult } from "../forge/gitlab.ts";
import type { ClaimedRun, Lease, RunOutcome } from "../scheduling/worker.ts";
import type { FingerprintedFinding } from "./fingerprint.ts";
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
  targetBranch: string;
  walkthrough: string | null;
  resolve: Resolution[];
};
export type ReplyRunPlan = { kind: "reply"; replies: Reply[] };
/** What a Run in `publishing` stores, so another pod can resume it. */
export type RunPlan = ReviewRunPlan | ReplyRunPlan;

export type Published = { outcome: RunOutcome; notice?: string };

const blocking: Finding["severity"][] = ["critical", "high"];

export type ReviewInput = {
  headSha: string;
  targetBranch: string;
  diffs: ReviewPlan["diffs"];
  /** The files of this Review's diff, the only ones whose Findings may be fixed. */
  touchedPaths: string[];
  commentOnly: boolean;
  findings: FingerprintedFinding[];
  /** Caps the Findings left after those already open or dismissed are dropped. */
  select(findings: FingerprintedFinding[]): FingerprintedFinding[];
  resolutions: Resolved[];
  walkthrough: string | undefined;
};

type Known = {
  id: string;
  fingerprint: string;
  state: string;
  hunkHash: string;
};

/**
 * Drops Findings that are already open, or dismissed with the same hunk hash.
 * A dismissed one whose hunk changed is replaced.
 */
function newFindings(input: ReviewInput, known: Known[]) {
  const byFingerprint = new Map(known.map((k) => [k.fingerprint, k]));
  const seen = new Set<string>();
  const fresh = input.findings.filter((finding) => {
    if (seen.has(finding.fingerprint)) return false;
    seen.add(finding.fingerprint);
    const existing = byFingerprint.get(finding.fingerprint);
    return (
      existing === undefined ||
      (existing.state === "dismissed" && existing.hunkHash !== finding.hunkHash)
    );
  });
  return input.select(fresh).map((finding) => ({
    finding,
    replaces: byFingerprint.get(finding.fingerprint)?.id ?? null,
  }));
}

/** Inserts the plan's Findings as `pending` inside the move to `publishing`. */
export async function stageReview(
  tx: postgres.TransactionSql,
  run: ClaimedRun,
  input: ReviewInput,
): Promise<ReviewRunPlan> {
  const { headSha } = input;
  const known = await tx<Known[]>`
    select id::text, fingerprint, state, hunk_hash as "hunkHash" from finding
    where change_request_id = ${run.changeRequestId}
      and state in ('open', 'dismissed') and fingerprint is not null`;
  const findings: PlannedFinding[] = [];
  for (const { finding, replaces } of newFindings(input, known)) {
    const { fingerprint, hunkHash, ...planned } = finding;
    const [row] = await tx<{ id: string }[]>`
      insert into finding (change_request_id, first_run_id, replaces_finding_id,
        severity, category, message, suggestion, path, start_line, end_line,
        side, fingerprint, hunk_hash, last_seen_head_sha)
      values (${run.changeRequestId}, ${run.id}, ${replaces},
        ${planned.severity}, ${planned.category}, ${planned.message},
        ${planned.suggestion ?? null}, ${planned.path}, ${planned.startLine},
        ${planned.endLine}, ${planned.side}, ${fingerprint}, ${hunkHash},
        ${headSha})
      returning id`;
    findings.push({ id: String(row?.id), finding: planned });
  }
  const fixedIds = input.resolutions
    .filter((r) => r.status === "fixed" && /^\d+$/.test(r.findingId))
    .map((r) => r.findingId);
  const resolve = await tx<Resolution[]>`
    select id::text as "findingId", discussion_id as "discussionId"
    from finding
    where change_request_id = ${run.changeRequestId} and state = 'open'
      and discussion_id is not null and id = any(${fixedIds}::bigint[])
      and path = any(${input.touchedPaths}::text[])
    order by id`;
  const [stillOpen] = await tx<{ blocking: boolean }[]>`
    select exists (
      select from finding
      where change_request_id = ${run.changeRequestId} and state = 'open'
        and severity = any(${blocking}::text[])
        and id <> all(${resolve.map((r) => r.findingId)}::bigint[])
    ) as blocking`;
  const blocked =
    stillOpen?.blocking === true ||
    findings.some((f) => blocking.includes(f.finding.severity));
  return {
    kind: "review",
    headSha,
    targetBranch: input.targetBranch,
    diffs: input.diffs,
    reviewerState: input.commentOnly
      ? undefined
      : blocked
        ? "requested_changes"
        : "reviewed",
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
  await sql`
    update change_request set last_reviewed_sha = ${plan.headSha},
      last_reviewed_target_branch = ${plan.targetBranch}
    where id = ${run.changeRequestId}`;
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
