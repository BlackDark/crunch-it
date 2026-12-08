import { noteMarker, type Result, statusMarker } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import type { ForgeContext } from "./forge-context.ts";
import type { MergeRequestTarget } from "./publish-review.ts";
import type { ReviewRunPlan } from "./publish-run.ts";
import { type RunCost, runTotals } from "./run-cost.ts";
import {
  type OpenFinding,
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

/** Skips that leave no trace on the Forge (data-model.md); every other skip shows a notice. */
const silentSkips = [
  "draft",
  "paused",
  "fork",
  "ignored_author",
  "ignored_label",
  "low_role_author",
];

/**
 * Runs of the Change Request numbered from 1 in start order. Queued and
 * silently skipped Runs have no number and are not shown.
 */
async function numberedRuns(sql: Sql, changeRequestId: number, runId: number) {
  const rows = await sql<(RunRow & { number: number })[]>`
    select id::text, kind, state, head_sha as "headSha",
           started_at as "startedAt",
           row_number() over (order by started_at, id)::int as number
    from run
    where change_request_id = ${changeRequestId} and kind <> 'cleanup'
      and (id = ${runId} or (started_at is not null and state <> 'queued'
        and not (state = 'skipped' and stop_reason = any(${silentSkips}::text[]))))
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

const noteUrl = (context: ForgeContext, noteId: number) =>
  `${context.baseUrl.replace(/\/$/, "")}/${context.projectPath}/-/merge_requests/${context.iid}#note_${noteId}`;

const commitUrl = (context: ForgeContext) => (sha: string) =>
  `${context.baseUrl.replace(/\/$/, "")}/${context.projectPath}/-/commit/${sha}`;

/** The newest published Review: its head, Verdict, open Findings and the fixes it found. */
async function reviewSummary(
  sql: Sql,
  context: ForgeContext,
  changeRequestId: number,
  /** A Run that just published; its row is still `publishing` until the worker ends it. */
  publishedRunId: number | undefined,
): Promise<ReviewSummary | undefined> {
  const [latest] = await sql<{ plan: ReviewRunPlan }[]>`
    select plan from run
    where change_request_id = ${changeRequestId} and plan->>'kind' = 'review'
      and (state = 'completed' or id = ${publishedRunId ?? null})
    order by id desc limit 1`;
  if (!latest) return undefined;
  const open = await sql<
    (Omit<OpenFinding, "url"> & { noteId: string | null })[]
  >`
    select coalesce(title, category) as title, severity, path,
           start_line as "startLine", end_line as "endLine",
           note_id::text as "noteId"
    from finding
    where change_request_id = ${changeRequestId} and state = 'open'
    order by array_position(array['critical','high','medium','low','nit'], severity), id`;
  return {
    headSha: latest.plan.headSha,
    verdict: latest.plan.verdict,
    fixed: latest.plan.resolve.length,
    open: open.map(({ noteId, ...finding }) => ({
      ...finding,
      url: noteId === null ? undefined : noteUrl(context, Number(noteId)),
    })),
  };
}

/** The walkthrough of the newest Review that was published. */
export async function latestWalkthrough(sql: Sql, changeRequestId: number) {
  const [row] = await sql<{ walkthrough: string | null }[]>`
    select plan->>'walkthrough' as walkthrough from run
    where change_request_id = ${changeRequestId} and state = 'completed'
      and plan->>'kind' = 'review'
    order by id desc limit 1`;
  return row?.walkthrough ?? undefined;
}

export type StatusUpdate = {
  changeRequestId: number;
  create: boolean;
  current: { id: number; kind: string; state: string; headSha: string | null };
  walkthrough?: string;
  notices: string[];
  simulated: boolean;
  cost?: RunCost;
  /** Set when the Run failed; the last attempt makes it permanent. */
  failure?: RunFailure;
};

/**
 * Renders and writes the Status Comment, remembering its id on the Change
 * Request (and in `context`) when it was created or found anew.
 */
export async function updateStatusComment(
  sql: Sql,
  context: ForgeContext,
  update: StatusUpdate,
): Promise<Result<void>> {
  const { changeRequestId, create, current, ...view } = update;
  const runs = await runLines(sql, changeRequestId, {
    ...current,
    totals: view.cost?.run,
  });
  const written = await writeStatusComment(context, {
    knownId: context.statusCommentId,
    create,
    body: renderStatus({
      ...view,
      ...runs,
      review: await reviewSummary(
        sql,
        context,
        changeRequestId,
        current.state === "completed" ? current.id : undefined,
      ),
      commitUrl: commitUrl(context),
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
  return { ok: true, value: undefined };
}
