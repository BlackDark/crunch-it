import {
  noteMarker,
  type Result,
  renderNote,
  statusMarker,
} from "@crunch-it/core";
import type { MergeRequestTarget } from "./publish-review.ts";

export type RunLine = {
  id: number;
  kind: string;
  state: string;
  headSha: string | null;
};

export type StatusView = {
  current: RunLine;
  /** Earlier Runs, newest first. */
  history: RunLine[];
  walkthrough?: string;
  notice?: string;
  simulated: boolean;
};

const headings: Record<string, string> = {
  running: "Reviewing",
  publishing: "Publishing the Review",
  publish_retry: "Publishing again after a Forge error",
  completed: "Review published",
  superseded: "Superseded by a newer push",
  cancelled: "Cancelled",
  failed: "Review failed",
  budget_exceeded: "Stopped: budget exceeded",
  skipped: "Skipped",
};

function runLine(run: RunLine) {
  const head = run.headSha ? ` at \`${run.headSha.slice(0, 8)}\`` : "";
  return `- Run ${run.id} (${run.kind}${head}): ${run.state}`;
}

export function renderStatus(view: StatusView) {
  const segments = [
    `**crunch-it** · ${headings[view.current.state] ?? view.current.state}`,
  ];
  if (view.simulated)
    segments.push(
      "Simulated Review: a scenario model wrote it, not a real one.",
    );
  if (view.notice) segments.push(view.notice);
  if (view.walkthrough) segments.push("**Walkthrough**", view.walkthrough);
  segments.push(
    "**Last Runs**",
    [view.current, ...view.history].map(runLine).join("\n"),
  );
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
