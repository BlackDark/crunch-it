import {
  codeBlock,
  noteMarker,
  type Result,
  renderNote,
  statusMarker,
} from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import type { ForgeContext } from "./forge-context.ts";
import type { MergeRequestTarget } from "./publish-review.ts";
import {
  type RunCost,
  runTotals,
  type Tokens,
  type Totals,
} from "./run-cost.ts";

export type RunLine = {
  id: number;
  kind: string;
  state: string;
  headSha: string | null;
  totals?: Totals;
};

export type RunFailure = {
  error: string;
  attempt: number;
  maxAttempts: number;
};

export type StatusView = {
  current: RunLine;
  /** Earlier Runs, newest first. */
  history: RunLine[];
  walkthrough?: string;
  notices: string[];
  simulated: boolean;
  cost?: RunCost;
  /** Set when the Run failed; the last attempt makes it permanent. */
  failure?: RunFailure;
};

const errorLimit = 500;

const headings: Record<string, string> = {
  retry_wait: "Retrying after a failure",
  running: "Reviewing",
  publishing: "Publishing the Review",
  publish_retry: "Publishing again after a Forge error",
  completed: "Review published",
  superseded: "Superseded by a newer push",
  cancelled: "Cancelled",
  failed: "Review failed",
  budget_exceeded: "Stopped: budget exceeded",
  skipped: "Skipped",
  merged: "Merge request merged",
  closed: "Merge request closed",
};

const count = (n: number) => n.toLocaleString("en-US");

const tokens = (t: Tokens) =>
  `${count(t.input)} input, ${count(t.output)} output, ${count(t.cached)} cached tokens`;

const usd = (cost: number) => `$${cost.toFixed(4)}`;

const total = (t: Totals) => `${t.unpriced ? ">= " : ""}${usd(t.cost)}`;

function runLine(run: RunLine) {
  const head = run.headSha ? ` at \`${run.headSha.slice(0, 8)}\`` : "";
  const cost = run.totals?.calls ? ` · ${total(run.totals)}` : "";
  return `- Run ${run.id} (${run.kind}${head}): ${run.state}${cost}`;
}

function details(summary: string, lines: string[]) {
  return `<details><summary>${summary}</summary>\n\n${lines.join("\n")}\n\n</details>`;
}

function costSegments(cost: RunCost) {
  if (cost.calls.length === 0) return [];
  return [
    `**Cost** · this Run: ${total(cost.run)} (${tokens(cost.run)}) · this Change Request: ${total(cost.changeRequest)}`,
    details(
      "Model calls",
      cost.calls.map(
        (call) =>
          `- ${call.role} \`${call.model}\`: ${tokens(call)} · ${call.cost === null ? "n/a" : usd(call.cost)}`,
      ),
    ),
  ];
}

function failureSegments(failure: RunFailure) {
  const error = codeBlock(failure.error.slice(0, errorLimit));
  if (failure.attempt < failure.maxAttempts)
    return [
      `Attempt ${failure.attempt} of ${failure.maxAttempts} failed; the Run tries again.`,
      error,
    ];
  return [
    `> [!caution]\n> The Review failed after ${failure.attempt} attempts. The previous Verdict stays.`,
    error,
  ];
}

export function renderStatus(view: StatusView) {
  const segments = [
    `**crunch-it** · ${headings[view.current.state] ?? view.current.state}`,
  ];
  if (view.simulated)
    segments.push(
      "Simulated Review: a scenario model wrote it, not a real one.",
    );
  if (view.failure) segments.push(...failureSegments(view.failure));
  segments.push(...view.notices);
  if (view.walkthrough) segments.push("**Walkthrough**", view.walkthrough);
  if (view.cost) segments.push(...costSegments(view.cost));
  segments.push(runLine(view.current));
  if (view.history.length > 0)
    segments.push(details("Run history", view.history.map(runLine)));
  return renderNote({ segments, marker: statusMarker });
}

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

async function history(
  sql: Sql,
  changeRequestId: number,
  runId: number,
): Promise<RunLine[]> {
  const rows = await sql<
    { id: string; kind: string; state: string; headSha: string | null }[]
  >`
    select id, kind, state, head_sha as "headSha" from run
    where change_request_id = ${changeRequestId} and id <> ${runId}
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

/** The walkthrough of the newest Review that was published. */
export async function latestWalkthrough(sql: Sql, changeRequestId: number) {
  const [row] = await sql<{ walkthrough: string | null }[]>`
    select plan->>'walkthrough' as walkthrough from run
    where change_request_id = ${changeRequestId} and state = 'completed'
      and plan->>'kind' = 'review'
    order by id desc limit 1`;
  return row?.walkthrough ?? undefined;
}

export type StatusUpdate = Omit<StatusView, "history"> & {
  changeRequestId: number;
  create: boolean;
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
  const { changeRequestId, create, ...view } = update;
  const written = await writeStatusComment(context, {
    knownId: context.statusCommentId,
    create,
    body: renderStatus({
      ...view,
      history: await history(sql, changeRequestId, view.current.id),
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
