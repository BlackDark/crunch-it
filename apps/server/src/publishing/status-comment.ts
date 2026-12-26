import {
  noteMarker,
  type Result,
  type ReviewerGuide,
  statusMarker,
} from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { silentSkip } from "../scheduling/stop-reasons.ts";
import { commitUrl, type ForgeContext, noteUrl } from "./forge-context.ts";
import type { MergeRequestTarget } from "./publish-review.ts";
import type { ReviewRunPlan } from "./publish-run.ts";
import { type RunCost, runTotals } from "./run-cost.ts";
import {
  footerPrefix,
  historySection,
  historySummaryPrefix,
  isPausedAlert,
  type OpenFinding,
  pausedAlert,
  type ReviewSummary,
  type RunFailure,
  type RunLine,
  renderStatus,
} from "./status-render.ts";

export type { RunFailure } from "./status-render.ts";

export type StatusCommentWrite = {
  knownId: number | null;
  body: string;
  /** Only a Run start after the silent-skip checks may create it. */
  create: boolean;
};

async function findStatusComment(
  target: MergeRequestTarget,
  knownId: number | null,
): Promise<Result<number | undefined>> {
  const { forge, projectId, iid, botUserId } = target;
  const ours = (note: { author: { id: number }; body: string }) =>
    note.author.id === botUserId && noteMarker(note.body) === statusMarker;
  if (knownId !== null) {
    const note = await forge.note(projectId, iid, knownId);
    if (note.ok && ours(note.value)) return { ok: true, value: knownId };
    if (!note.ok && note.status !== 404) return note;
  }
  const notes = await forge.notes(projectId, iid);
  if (!notes.ok) return notes;
  return { ok: true, value: notes.value.find(ours)?.id };
}

export async function writeStatusComment(
  target: MergeRequestTarget,
  write: StatusCommentWrite,
): Promise<Result<number | undefined>> {
  const found = await findStatusComment(target, write.knownId);
  if (!found.ok) return found;
  const { forge, projectId, iid } = target;
  if (found.value !== undefined) {
    const edited = await forge.editNote(
      projectId,
      iid,
      found.value,
      write.body,
    );
    return edited.ok ? { ok: true, value: found.value } : edited;
  }
  if (!write.create) return { ok: true, value: undefined };
  const created = await forge.createNote(projectId, iid, write.body);
  return created.ok ? { ok: true, value: created.value.id } : created;
}

type RunRow = {
  id: string;
  kind: string;
  state: string;
  headSha: string | null;
  startedAt: Date | null;
};

/**
 * Runs of the Change Request numbered from 1 in start order. Queued and
 * silently skipped Runs have no number and are not shown.
 */
async function numberedRuns(sql: Sql, changeRequestId: number, runId: number) {
  const rows = await sql<(RunRow & { number: number })[]>`
    select id::text, kind, state, head_sha as "headSha",
           started_at as "startedAt",
           row_number() over (order by started_at, id)::int as number
    from run r
    where change_request_id = ${changeRequestId} and kind <> 'cleanup'
      and (id = ${runId} or (started_at is not null and state <> 'queued'
        and not ${silentSkip(sql)}))
    order by started_at nulls last, id`;
  return rows;
}

async function runLines(
  sql: Sql,
  changeRequestId: number,
  current: Omit<RunLine, "number" | "startedAt"> & { id: number },
) {
  const rows = await numberedRuns(sql, changeRequestId, current.id);
  const own = rows.find((row) => Number(row.id) === current.id);
  const earlier = rows
    .filter((row) => Number(row.id) !== current.id)
    .reverse()
    .slice(0, 9);
  const totals = await runTotals(
    sql,
    earlier.map((row) => Number(row.id)),
  );
  const { id: _, ...shown } = current;
  return {
    current: {
      ...shown,
      number: own?.number ?? rows.length + 1,
      startedAt: own?.startedAt ?? null,
    },
    history: earlier.map((row) => ({
      number: row.number,
      kind: row.kind,
      state: row.state,
      headSha: row.headSha,
      startedAt: row.startedAt,
      totals: totals.get(Number(row.id)),
    })),
  };
}

/** Whether the open Findings are exactly those the Verdict weighed: none reopened or added since. */
function weighedByVerdict(
  plan: ReviewRunPlan,
  runId: string,
  open: { id: string; firstRunId: string }[],
) {
  if (plan.weighed === undefined) return false;
  const weighed = new Set(plan.weighed);
  return open.every(
    (finding) => finding.firstRunId === runId || weighed.has(finding.id),
  );
}

/**
 * The newest published Review: its head, Verdict, open Findings, the fixes it
 * found, and its walkthrough and Reviewer Guide, so a Run that is still going
 * or failed never shows text from a Review it did not publish.
 */
async function publishedReview(
  sql: Sql,
  context: ForgeContext,
  changeRequestId: number,
  /** A Run that just published; its row is still `publishing` until the worker ends it. */
  publishedRunId: number | undefined,
): Promise<(ReviewOverview & { review: ReviewSummary }) | undefined> {
  const [latest] = await sql<{ id: string; plan: ReviewRunPlan }[]>`
    select id, plan from run
    where change_request_id = ${changeRequestId} and plan->>'kind' = 'review'
      and (state = 'completed' or id = ${publishedRunId ?? null})
    order by id desc limit 1`;
  if (!latest) return undefined;
  const open = await sql<
    (Omit<OpenFinding, "url"> & {
      id: string;
      noteId: string | null;
      firstRunId: string;
    })[]
  >`
    select id::text, coalesce(title, category) as title, severity, path,
           start_line as "startLine", end_line as "endLine",
           note_id::text as "noteId", first_run_id::text as "firstRunId"
    from finding
    where change_request_id = ${changeRequestId} and state = 'open'
    order by array_position(array['critical','high','medium','low','nit'], severity), id`;
  const openOf = (ids: string[] = []) =>
    open.filter((finding) => ids.includes(finding.id)).length;
  return {
    walkthrough: latest.plan.walkthrough ?? undefined,
    guide: latest.plan.guide ?? undefined,
    review: {
      headSha: latest.plan.headSha,
      verdict: latest.plan.verdict,
      fixed: latest.plan.fixed ?? latest.plan.resolve.length,
      judgedOpen: openOf(latest.plan.judgedOpen),
      unjudged: openOf(latest.plan.unjudged),
      weighed: weighedByVerdict(latest.plan, latest.id, open),
      open: open.map(({ id: _, noteId, firstRunId: __, ...finding }) => ({
        ...finding,
        url: noteId === null ? undefined : noteUrl(context, Number(noteId)),
      })),
    },
  };
}

export type ReviewOverview = { walkthrough?: string; guide?: ReviewerGuide };

/** The walkthrough and Reviewer Guide of the newest completed Review, for a Review that keeps them. */
export async function latestOverview(
  sql: Sql,
  changeRequestId: number,
): Promise<ReviewOverview> {
  const [row] = await sql<
    { walkthrough: string | null; guide: ReviewerGuide | null }[]
  >`
    select plan->>'walkthrough' as walkthrough, plan->'guide' as guide from run
    where change_request_id = ${changeRequestId} and state = 'completed'
      and plan->>'kind' = 'review'
    order by id desc limit 1`;
  return {
    walkthrough: row?.walkthrough ?? undefined,
    guide: row?.guide ?? undefined,
  };
}

export type StatusUpdate = {
  changeRequestId: number;
  create: boolean;
  current: { id: number; kind: string; state: string; headSha: string | null };
  notices: string[];
  simulated: boolean;
  cost?: RunCost;
  /** Set when the Run failed; the last attempt makes it permanent. */
  failure?: RunFailure;
};

/**
 * Runs `write` while holding a lock on this Change Request's Status Comment,
 * so a Run's update and `syncPausedBox` never interleave their read and write.
 */
async function withStatusLock<T>(
  sql: Sql,
  changeRequestId: number,
  write: () => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`status-comment:${changeRequestId}`}))`;
    return write();
  }) as Promise<T>;
}

/**
 * Renders and writes the Status Comment, remembering its id on the Change
 * Request (and in `context`) when it was created or found anew.
 */
export async function updateStatusComment(
  sql: Sql,
  context: ForgeContext,
  update: StatusUpdate,
): Promise<Result<{ written: boolean }>> {
  const { changeRequestId, create, current, ...view } = update;
  return withStatusLock(sql, changeRequestId, () =>
    renderAndWrite(sql, context, changeRequestId, create, current, view),
  );
}

async function renderAndWrite(
  sql: Sql,
  context: ForgeContext,
  changeRequestId: number,
  create: StatusUpdate["create"],
  current: StatusUpdate["current"],
  view: Omit<StatusUpdate, "changeRequestId" | "create" | "current">,
): Promise<Result<{ written: boolean }>> {
  const runs = await runLines(sql, changeRequestId, {
    ...current,
    totals: view.cost?.run,
  });
  const review = await publishedReview(
    sql,
    context,
    changeRequestId,
    current.state === "completed" ? current.id : undefined,
  );
  const paused = await pausedState(sql, changeRequestId);
  const written = await writeStatusComment(context, {
    knownId: context.statusCommentId,
    create,
    body: renderStatus({
      ...view,
      ...runs,
      ...review,
      commitUrl: (sha) => commitUrl(context, sha),
      botUsername: context.botUsername ?? undefined,
      ...(paused ? { paused } : {}),
    }),
  });
  if (!written.ok) return written;
  if (
    written.value !== undefined &&
    written.value !== context.statusCommentId
  ) {
    context.statusCommentId = written.value;
    await sql`
      update change_request set status_comment_id = ${written.value}
      where id = ${changeRequestId}`;
  }
  return { ok: true, value: { written: written.value !== undefined } };
}

async function pausedState(sql: Sql, changeRequestId: number) {
  const [row] = await sql<{ paused: boolean; pausedBy: string | null }[]>`
    select paused, paused_by as "pausedBy" from change_request
    where id = ${changeRequestId}`;
  return row?.paused ? { by: row.pausedBy } : undefined;
}

/**
 * Adds or removes the paused box at the top of an existing Status Comment
 * after `pause` or `resume`, leaving the rest as the last Run wrote it. A
 * Change Request without one gets none: only a Run start creates it. It
 * holds the Status Comment lock, so a Run writing at the same time either
 * renders the new state or is edited after.
 */
export function syncPausedBox(
  sql: Sql,
  context: ForgeContext,
  changeRequestId: number,
): Promise<Result<void>> {
  return withStatusLock(sql, changeRequestId, () =>
    editPausedBox(sql, context, changeRequestId),
  );
}

/**
 * Replaces the Run history of an existing Status Comment after a reply Run,
 * so its cost counts at once, leaving the rest as the last Review wrote it.
 * A Change Request without one gets none: only a Run start creates it. It
 * holds the Status Comment lock, like `syncPausedBox`.
 */
export function syncRunHistory(
  sql: Sql,
  context: ForgeContext,
  run: {
    id: number;
    changeRequestId: number;
    kind: string;
    state: string;
    headSha: string | null;
  },
  cost: RunCost,
): Promise<Result<void>> {
  return withStatusLock(sql, run.changeRequestId, () =>
    editRunHistory(sql, context, run, cost),
  );
}

async function editRunHistory(
  sql: Sql,
  context: ForgeContext,
  run: Parameters<typeof syncRunHistory>[2],
  cost: RunCost,
): Promise<Result<void>> {
  const found = await findStatusComment(context, context.statusCommentId);
  if (!found.ok) return found;
  if (found.value === undefined) return { ok: true, value: undefined };
  const { forge, projectId, iid } = context;
  const note = await forge.note(projectId, iid, found.value);
  if (!note.ok)
    return note.status === 404 ? { ok: true, value: undefined } : note;
  const { id, changeRequestId, ...current } = run;
  const runs = await runLines(sql, changeRequestId, {
    id,
    ...current,
    totals: cost.run,
  });
  const history = historySection({ ...runs, cost });
  const body = replaceHistory(note.value.body, history);
  if (body === undefined || body === note.value.body)
    return { ok: true, value: undefined };
  const edited = await forge.editNote(projectId, iid, found.value, body);
  if (!edited.ok && edited.status !== 404) return edited;
  return { ok: true, value: undefined };
}

/**
 * The body with its Run history swapped, or added before the footer when it
 * has none yet (a first Review that failed before any model call); unset
 * when the body has neither. The history is the last section before the
 * footer, so the last match is ours even when a walkthrough above it quotes
 * the same summary.
 */
function replaceHistory(body: string, history: string) {
  const start = body.lastIndexOf(historySummaryPrefix);
  if (start < 0) {
    const footer = body.lastIndexOf(footerPrefix);
    if (footer < 0) return undefined;
    return `${body.slice(0, footer)}${history}\n\n${body.slice(footer)}`;
  }
  const close = "</details>";
  const end = body.indexOf(close, start);
  if (end < 0) return undefined;
  return body.slice(0, start) + history + body.slice(end + close.length);
}

async function editPausedBox(
  sql: Sql,
  context: ForgeContext,
  changeRequestId: number,
): Promise<Result<void>> {
  const paused = await pausedState(sql, changeRequestId);
  const found = await findStatusComment(context, context.statusCommentId);
  if (!found.ok) return found;
  if (found.value === undefined) return { ok: true, value: undefined };
  const { forge, projectId, iid } = context;
  const note = await forge.note(projectId, iid, found.value);
  if (!note.ok)
    return note.status === 404 ? { ok: true, value: undefined } : note;
  const segments = note.value.body
    .split("\n\n")
    .filter((segment) => !isPausedAlert(segment));
  if (paused)
    segments.unshift(pausedAlert(paused.by, context.botUsername ?? undefined));
  const body = segments.join("\n\n");
  if (body === note.value.body) return { ok: true, value: undefined };
  const edited = await forge.editNote(projectId, iid, found.value, body);
  if (!edited.ok && edited.status !== 404) return edited;
  return { ok: true, value: undefined };
}
