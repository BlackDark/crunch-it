import {
  type Finding,
  type HostConfig,
  type LearningCaps,
  type Resolution as Resolved,
  type ReviewerGuide,
  type Severity,
  type Verdict,
  type VerdictPolicy,
  verdict,
} from "@crunch-it/core";
import type postgres from "postgres";
import type { Sql } from "../db/client.ts";
import type { RunReport } from "../engine/client.ts";
import type { GitlabResult } from "../forge/gitlab.ts";
import { webLearningUrl } from "../learnings/learning-command.ts";
import { markApplied } from "../learnings/learning-store.ts";
import type { ClaimedRun, Lease, RunOutcome } from "../scheduling/worker.ts";
import type { FindingsToJudge } from "./findings-to-judge.ts";
import type { FingerprintedFinding } from "./fingerprint.ts";
import { commitUrl, type ForgeContext } from "./forge-context.ts";
import { publishReplies, type Reply } from "./publish-replies.ts";
import {
  approveHead,
  type PlannedFinding,
  publishReview,
  type Resolution,
  type ReviewPlan,
  resolveFixed,
} from "./publish-review.ts";
import { recordThreads } from "./reconcile.ts";
import {
  markOffered,
  type PlannedLearnings,
  publishLearnings,
} from "./run-learnings.ts";

export type ReviewRunPlan = ReviewPlan & {
  kind: "review";
  /** Unset on a comment-only Run (ADR 0003). */
  verdict?: Verdict;
  targetBranch: string;
  walkthrough: string | null;
  /** Unset in older plans. */
  guide?: ReviewerGuide | null;
  /** The effort label the Review sets, when the config turns effort labels on. */
  effortLabel?: number;
  resolve: Resolution[];
  /** The Findings still open that the Verdict weighed, besides the new ones; unset in older plans. */
  weighed?: string[];
  /** The earlier Findings in changed files this Review judged still open; unset in older plans. */
  judgedOpen?: string[];
  /** The Findings still open that no Review judged since their file changed; unset in older plans. */
  unjudged?: string[];
  /** The Findings it was asked about whose thread a person had resolved; unset in older plans. */
  askedResolved?: string[];
  /** The Findings this Review resolved as fixed, set once their threads are resolved. */
  fixed?: number;
  /** Unset in older plans. */
  learnings?: PlannedLearnings;
  /** Set when one or more review cohorts hit their cap before finishing. */
  incompleteCohorts?: { count: number; total: number };
};
export type ReplyRunPlan = {
  kind: "reply";
  replies: Reply[];
  /** Learnings the replies applied; unset in older plans. */
  appliedLearnings?: number[];
  /** The cap that stopped the Run before it answered every discussion. */
  cap?: string;
};
/** What a Run in `publishing` stores, so another pod can resume it. */
export type RunPlan = ReviewRunPlan | ReplyRunPlan;

type ReplyReport = Pick<
  RunReport,
  "stopReason" | "message" | "replies" | "appliedLearnings"
>;

/**
 * The plan of a reply Run: the replies the engine submitted, also when a cap
 * stopped it, and a stop note in each `triggered` discussion left without one,
 * so no note that asked goes unanswered. Unset when there is nothing to post.
 */
export function replyPlan(
  report: ReplyReport,
  triggered: string[],
  botUsername: string | null,
): ReplyRunPlan | undefined {
  const capped = report.stopReason === "budget_exceeded";
  if (report.stopReason !== "completed" && !capped) return undefined;
  const answered = new Set(report.replies.map((r) => r.discussionId));
  const stopNotes = capped
    ? triggered
        .filter((discussionId) => !answered.has(discussionId))
        .map((discussionId) => ({
          discussionId,
          text: replyStopNote(botUsername),
        }))
    : [];
  const replies = [...report.replies, ...stopNotes];
  if (replies.length === 0) return undefined;
  return {
    kind: "reply",
    replies,
    appliedLearnings: report.appliedLearnings,
    ...(capped ? { cap: report.message } : {}),
  };
}

function replyStopNote(botUsername: string | null) {
  const ask = botUsername ? `\`@${botUsername} <question>\`` : "a new mention";
  return `I stopped before I could answer this one: the reply Run reached its budget. Ask again with ${ask}.`;
}

export type Published = { outcome: RunOutcome; notice?: string };

/** The Verdict policy of a Run; unset when the Run only comments. */
export type ReviewPolicy = Omit<VerdictPolicy, "open"> | undefined;

export type ReviewInput = {
  headSha: string;
  targetBranch: string;
  diffs: ReviewPlan["diffs"];
  /** The only earlier Findings this Review may fix. */
  judge: FindingsToJudge;
  policy: ReviewPolicy;
  findings: FingerprintedFinding[];
  /** Caps the Findings left after those already open or dismissed are dropped. */
  select(findings: FingerprintedFinding[]): FingerprintedFinding[];
  resolutions: Resolved[];
  walkthrough: string | undefined;
  guide: ReviewerGuide | undefined;
  effortLabels: boolean;
  incompleteCohorts?: { count: number; total: number };
  /** What the Run reported, and the dismissed Findings it was offered. */
  learnings?: PlannedLearnings & { offered: string[] };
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
  const replaced = new Set<string>();
  for (const { finding, replaces } of newFindings(input, known)) {
    const { fingerprint, hunkHash, ...planned } = finding;
    const [row] = await tx<{ id: string }[]>`
      insert into finding (change_request_id, first_run_id, replaces_finding_id,
        severity, title, category, message, suggestion, path, start_line, end_line,
        side, fingerprint, hunk_hash, last_seen_head_sha)
      values (${run.changeRequestId}, ${run.id}, ${replaces},
        ${planned.severity}, ${planned.title}, ${planned.category}, ${planned.message},
        ${planned.suggestion ?? null}, ${planned.path}, ${planned.startLine},
        ${planned.endLine}, ${planned.side}, ${fingerprint}, ${hunkHash},
        ${headSha})
      returning id`;
    findings.push({ id: String(row?.id), finding: planned });
    if (replaces !== null) replaced.add(replaces);
  }
  const asked = new Set(input.judge.ask.map((f) => f.id));
  const fixedIds = [
    ...input.resolutions
      .filter((r) => r.status === "fixed" && asked.has(r.findingId))
      .map((r) => r.findingId),
    ...input.judge.takenBack,
  ].filter((id) => !replaced.has(id));
  const fixedRows = await tx<
    (Omit<Resolution, "finding"> &
      Omit<Finding, "suggestion"> & {
        suggestion: string | null;
      })[]
  >`
    select id::text as "findingId", discussion_id as "discussionId",
           severity, coalesce(title, category) as title, category, message,
           suggestion, path, start_line as "startLine", end_line as "endLine",
           side
    from finding
    where change_request_id = ${run.changeRequestId} and state in ('open', 'dismissed')
      and discussion_id is not null and id = any(${fixedIds}::bigint[])
    order by id`;
  const resolve: Resolution[] = fixedRows.map(
    ({ findingId, discussionId, suggestion, ...finding }) => ({
      findingId,
      discussionId,
      finding: { ...finding, ...(suggestion === null ? {} : { suggestion }) },
    }),
  );
  const stillOpen = await tx<{ id: string; severity: Severity }[]>`
    select id::text, severity from finding
    where change_request_id = ${run.changeRequestId} and state = 'open'
      and id <> all(${resolve.map((r) => r.findingId)}::bigint[])`;
  const judged = new Set(input.resolutions.map((r) => r.findingId));
  const [previous] = await tx<{ unjudged: string[] | null }[]>`
    select plan->'unjudged' as unjudged from run
    where change_request_id = ${run.changeRequestId} and state = 'completed'
      and plan->>'kind' = 'review'
    order by id desc limit 1`;
  const waiting = new Set(previous?.unjudged ?? []);
  const outcome =
    input.policy &&
    verdict({
      ...input.policy,
      open: [
        ...stillOpen.map((f) => f.severity),
        ...findings.map((f) => f.finding.severity),
      ],
    });
  return {
    kind: "review",
    headSha,
    targetBranch: input.targetBranch,
    diffs: input.diffs,
    verdict: outcome,
    ...publishedVerdict(outcome),
    walkthrough: input.walkthrough ?? null,
    guide: input.guide ?? null,
    ...(input.effortLabels && input.guide?.effort !== undefined
      ? { effortLabel: input.guide.effort }
      : {}),
    findings,
    resolve: [...resolve],
    weighed: stillOpen.map((f) => f.id),
    judgedOpen: stillOpen.filter((f) => judged.has(f.id)).map((f) => f.id),
    unjudged: stillOpen
      .filter(
        (f) => !judged.has(f.id) && (waiting.has(f.id) || asked.has(f.id)),
      )
      .map((f) => f.id),
    askedResolved: input.judge.ask
      .filter((f) => f.threadResolved)
      .map((f) => f.id),
    ...(input.incompleteCohorts !== undefined
      ? { incompleteCohorts: input.incompleteCohorts }
      : {}),
    ...(await plannedLearnings(
      tx,
      run,
      input.learnings,
      new Set(resolve.map((r) => r.findingId)),
    )),
  };
}

async function plannedLearnings(
  tx: postgres.TransactionSql,
  run: ClaimedRun,
  learnings: ReviewInput["learnings"],
  fixed: ReadonlySet<string>,
): Promise<{ learnings?: PlannedLearnings }> {
  if (learnings === undefined) return {};
  const { offered, ...planned } = learnings;
  await markOffered(tx, run.changeRequestId, offered);
  // A fixed Finding was not dismissed, so it shows no convention.
  const proposals = planned.proposals.filter((p) => !fixed.has(p.findingId));
  return { learnings: { ...planned, proposals } };
}

function publishedVerdict(
  outcome: Verdict | undefined,
): Pick<ReviewPlan, "reviewerState" | "approval"> {
  if (outcome === undefined) return { reviewerState: undefined };
  if (outcome === "approved")
    return { reviewerState: "reviewed", approval: "approve" };
  return { reviewerState: outcome, approval: "withdraw" };
}

const isTransient = (status: number) =>
  status === 0 || status === 429 || status >= 500;

function failure(error: {
  error: string;
  status: number;
  retryAfterMs?: number;
}): Published {
  return {
    outcome: isTransient(error.status)
      ? {
          state: "publish_retry",
          error: error.error,
          ...(error.retryAfterMs !== undefined
            ? { retryAfterMs: error.retryAfterMs }
            : {}),
        }
      : { state: "failed", error: error.error },
  };
}

const effortLabel = (effort: number) => `review-effort::${effort}`;

/** Sets the Review's effort label and removes the other effort levels. */
function labelEffort(context: ForgeContext, effort: number) {
  return context.forge.changeLabels(context.projectId, context.iid, {
    add: [effortLabel(effort)],
    remove: [1, 2, 3, 4, 5].filter((e) => e !== effort).map(effortLabel),
  });
}

const approvalConflictNotice =
  "New commits arrived before the approval, so this Review does not approve. The next Run decides again.";

/**
 * Remembers the reviewer state this Run set, or none when the Bot User holds
 * no reviewer slot, and says why a Review carries none.
 */
async function recordReviewerState(
  sql: Sql,
  context: ForgeContext,
  run: ClaimedRun,
  state: string,
) {
  const reviewers = await context.forge.reviewers(
    context.projectId,
    context.iid,
  );
  if (!reviewers.ok) return undefined;
  const isReviewer = reviewers.value.some(
    (r) => r.user.id === context.botUserId,
  );
  await sql`
    update change_request set reviewer_state = ${isReviewer ? state : null}
    where id = ${run.changeRequestId}`;
  if (isReviewer) return undefined;
  return context.capabilities.tier === "premium" ||
    context.capabilities.tier === "ultimate"
    ? "The Bot User is not a reviewer, so the Review carries no reviewer state."
    : "A human reviewer holds the only reviewer slot, so the Review carries no reviewer state.";
}

/** Step 8, skipped on a comment-only Run; a conflict leaves the rest done. */
async function approve(
  context: ForgeContext,
  plan: ReviewRunPlan,
  lease: Lease,
): Promise<GitlabResult<{ state?: string; notice?: string }>> {
  if (plan.reviewerState === undefined) return { ok: true, value: {} };
  if (plan.approval !== "approve")
    return { ok: true, value: { state: plan.reviewerState } };
  const approved = await approveHead(context, plan.headSha, () =>
    lease.verify(),
  );
  if (!approved.ok) return approved;
  return {
    ok: true,
    value:
      approved.value === "approved"
        ? { state: "approved" }
        : { state: plan.reviewerState, notice: approvalConflictNotice },
  };
}

export type PublishRunDeps = {
  sql: Sql;
  diffRefsRetryMs?: number;
  host: { learningCaps: LearningCaps; learningsAllowed: boolean } & Pick<
    HostConfig,
    "publicUrl" | "forges"
  >;
};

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
    return {
      outcome: { state: "superseded", stopReason: published.value.stopReason },
    };
  }
  await recordThreads(sql, ids, published.value.threads);
  let fixed = 0;
  const resolved = await resolveFixed(context, plan.resolve, {
    fixedIn: { sha: plan.headSha, url: commitUrl(context, plan.headSha) },
    verify: () => lease.verify(),
    fixed: async (findingId) => {
      await sql`
        update finding set state = 'fixed', dismissed_by = null
        where id = ${findingId} and state in ('open', 'dismissed')`;
      fixed++;
    },
  });
  if (!resolved.ok) return failure(resolved);
  await sql`
    update run set plan = jsonb_set(plan, '{fixed}', ${fixed}::text::jsonb)
    where id = ${run.id}`;
  const approval = await approve(context, plan, lease);
  if (!approval.ok) return failure(approval);
  const { state, notice } = approval.value;
  if (notice === approvalConflictNotice)
    await sql`
      update run set plan = jsonb_set(plan, '{verdict}', '"reviewed"')
      where id = ${run.id}`;
  const reviewerNotice =
    state === undefined
      ? undefined
      : await recordReviewerState(sql, context, run, state);
  let labelNotice: string | undefined;
  if (plan.effortLabel !== undefined) {
    if (!(await lease.verify()))
      return failure({ error: "lease lost", status: 0 });
    const labelled = await labelEffort(context, plan.effortLabel);
    if (!labelled.ok && isTransient(labelled.status)) return failure(labelled);
    if (!labelled.ok)
      labelNotice = `The effort label could not be set: ${labelled.error}`;
  }
  // A plan staged before the host turned Learnings off publishes none.
  const learned = deps.host.learningsAllowed
    ? await publishLearnings(
        sql,
        context,
        run,
        plan.learnings ?? { applied: [], proposals: [] },
        {
          caps: deps.host.learningCaps,
          verify: () => lease.verify(),
          learningUrl: webLearningUrl(deps.host, context.baseUrl),
        },
      )
    : { ok: true as const, value: [] };
  if (!learned.ok) return failure(learned);
  await sql`
    update change_request set last_reviewed_sha = ${plan.headSha},
      last_reviewed_target_branch = ${plan.targetBranch}
    where id = ${run.changeRequestId}`;
  return {
    outcome: { state: "completed" },
    notice:
      [notice, reviewerNotice, labelNotice, ...learned.value]
        .filter(Boolean)
        .join(" ") || undefined,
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
  if (!posted.ok) return failure(posted);
  if (deps.host.learningsAllowed)
    await markApplied(deps.sql, plan.appliedLearnings ?? []);
  if (plan.cap !== undefined)
    return {
      outcome: {
        state: "budget_exceeded",
        stopReason: "budget_exceeded",
        error: plan.cap,
      },
    };
  return { outcome: { state: "completed" } };
}
