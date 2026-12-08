import {
  accessLevels,
  commandOverrideLayer,
  type HostConfig,
  noteMarker,
  type Result,
  refusalMarker,
  renderNote,
} from "@crunch-it/core";
import type postgres from "postgres";
import { z } from "zod";
import type { Sql } from "../db/client.ts";
import type { GitlabResult } from "../forge/gitlab.ts";
import {
  type ForgeAccess,
  type ForgeContext,
  forgeContext,
} from "../publishing/forge-context.ts";
import type { RunScheduler } from "../scheduling/scheduler.ts";
import {
  finishNoteEvent,
  type NoteClaim,
  type NoteOutcome,
} from "./note-events.ts";
import { type Command, noteIntent } from "./note-intent.ts";

export type NoteHost = Pick<HostConfig, "commandOverrides" | "replyMinRole">;

export type NoteDeps = {
  sql: Sql;
  forge: ForgeAccess;
  scheduler: RunScheduler;
  host: NoteHost;
};

export type Processed =
  | { kind: "done" }
  | { kind: "retry"; error: string }
  | { kind: "failed"; error: string };

type Step<T> = Result<T, Processed>;

const notePayload = z.object({
  user: z.object({ username: z.string() }).nullish(),
  object_attributes: z.object({
    id: z.number(),
    note: z.string(),
    author_id: z.number(),
    discussion_id: z.string(),
  }),
  merge_request: z
    .object({
      author_id: z.number().nullish(),
      source_project_id: z.number().nullish(),
      target_project_id: z.number().nullish(),
      source_branch: z.string().nullish(),
      target_branch: z.string().nullish(),
      state: z.string().nullish(),
      draft: z.boolean().nullish(),
      last_commit: z.object({ id: z.string() }).nullish(),
    })
    .nullish(),
});
type NotePayload = z.infer<typeof notePayload>;

const done: Processed = { kind: "done" };

/** 401 and 403 mean a broken token, which an operator can fix: back off. */
function forgeFailure(result: { error: string; status: number }): Processed {
  const transient =
    result.status === 0 ||
    result.status === 401 ||
    result.status === 403 ||
    result.status === 429 ||
    result.status >= 500;
  return { kind: transient ? "retry" : "failed", error: result.error };
}

const fromForge = <T>(result: GitlabResult<T>): Step<T> =>
  result.ok ? result : { ok: false, error: forgeFailure(result) };

async function commit(
  deps: NoteDeps,
  claim: NoteClaim,
  outcome: NoteOutcome,
  effects: (tx: postgres.TransactionSql) => Promise<unknown> = async () => {},
): Promise<Processed> {
  const applied = await deps.sql.begin(async (tx) => {
    if (!(await finishNoteEvent(tx, claim, outcome))) return false;
    await effects(tx);
    return true;
  });
  if (!applied)
    console.error(`note event ${claim.eventId}: claim lost, nothing applied`);
  return done;
}

/** A 404 from `members/all` means the user is not a member. */
async function accessLevel(
  context: ForgeContext,
  userId: number,
): Promise<Step<number>> {
  const member = await context.forge.member(context.projectId, userId);
  if (member.ok) return { ok: true, value: member.value.access_level };
  if (member.status === 404) return { ok: true, value: 0 };
  return fromForge(member);
}

/**
 * A Thread belongs to the Bot User when a Finding names it, or, before the
 * readback stored that, when the Bot User wrote its root note.
 */
async function isBotThread(
  sql: Sql,
  context: ForgeContext,
  changeRequestId: number,
  discussionId: string,
): Promise<Step<boolean>> {
  const [known] = await sql`
    select 1 from finding
    where change_request_id = ${changeRequestId} and discussion_id = ${discussionId}`;
  if (known) return { ok: true, value: true };
  const discussion = await context.forge.discussion(
    context.projectId,
    context.iid,
    discussionId,
  );
  if (!discussion.ok)
    return discussion.status === 404
      ? { ok: false, error: { kind: "failed", error: discussion.error } }
      : fromForge(discussion);
  const root = discussion.value.notes[0];
  return { ok: true, value: root?.author.id === context.botUserId };
}

type Facts = {
  authorId: number | null;
  isFork: boolean;
  headSha: string | null;
  /** Set for forks and authors below Developer role. */
  authorisedHeadSha: string | null;
  fields: NonNullable<NotePayload["merge_request"]>;
};

/**
 * `is_fork` and the author come from the Note payload, or from the live merge
 * request when the payload lacks them; never a default.
 */
async function changeRequestFacts(
  context: ForgeContext,
  payload: NotePayload,
): Promise<Step<Facts>> {
  let fields = payload.merge_request ?? {};
  if (
    fields.author_id == null ||
    fields.source_project_id == null ||
    fields.target_project_id == null
  ) {
    const live = fromForge(
      await context.forge.mergeRequest(context.projectId, context.iid),
    );
    if (!live.ok) return live;
    fields = {
      ...fields,
      author_id: live.value.author.id,
      source_project_id: live.value.source_project_id,
      target_project_id: live.value.target_project_id,
      last_commit: fields.last_commit ?? { id: live.value.sha },
    };
  }
  const isFork = fields.source_project_id !== fields.target_project_id;
  const headSha = fields.last_commit?.id ?? null;
  let trusted = false;
  if (!isFork && fields.author_id != null) {
    const level = await accessLevel(context, fields.author_id);
    if (!level.ok) return level;
    trusted = level.value >= accessLevels.developer;
  }
  return {
    ok: true,
    value: {
      authorId: fields.author_id ?? null,
      isFork,
      headSha,
      authorisedHeadSha: trusted ? null : headSha,
      fields,
    },
  };
}

async function hydrate(
  tx: postgres.TransactionSql,
  changeRequestId: number,
  facts: Facts,
) {
  const { fields } = facts;
  await tx`
    update change_request set
      author_id = coalesce(author_id, ${facts.authorId}),
      is_fork = coalesce(is_fork, ${facts.isFork}),
      source_branch = coalesce(source_branch, ${fields.source_branch ?? null}),
      target_branch = coalesce(target_branch, ${fields.target_branch ?? null}),
      head_sha = coalesce(head_sha, ${facts.headSha}),
      state = coalesce(state, ${fields.state ?? null}),
      draft = coalesce(draft, ${fields.draft ?? null})
    where id = ${changeRequestId}`;
}

type Note = NotePayload["object_attributes"];

/**
 * Posts a short refusal once per user per change request per hour, carrying
 * the event's marker so a retry never posts it twice.
 */
async function refuse(
  deps: NoteDeps,
  context: ForgeContext,
  claim: NoteClaim,
  note: Note,
  text: string,
): Promise<Processed> {
  const [limited] = await deps.sql`
    select 1 from event
    where change_request_id = ${claim.changeRequestId} and outcome = 'refused'
      and processed_at > now() - interval '1 hour'
      and payload->'object_attributes'->>'author_id' = ${String(note.author_id)}`;
  if (limited) return commit(deps, claim, "ignored");
  const marker = refusalMarker(claim.eventId);
  const notes = fromForge(
    await context.forge.notes(context.projectId, context.iid),
  );
  if (!notes.ok) return notes.error;
  const posted = notes.value.some(
    (n) => n.author.id === context.botUserId && noteMarker(n.body) === marker,
  );
  if (!posted) {
    const reply = await context.forge.replyToDiscussion(
      context.projectId,
      context.iid,
      note.discussion_id,
      renderNote({ segments: [text], marker }),
    );
    if (!reply.ok)
      return reply.status === 404
        ? { kind: "failed", error: reply.error }
        : forgeFailure(reply);
  }
  return commit(deps, claim, "refused");
}

async function setPaused(
  tx: postgres.TransactionSql,
  changeRequestId: number,
  paused: boolean,
) {
  await tx`update change_request set paused = ${paused} where id = ${changeRequestId}`;
  if (!paused) return;
  await tx`
    update run set state = 'cancelled', stop_reason = 'paused', finished_at = now()
    where change_request_id = ${changeRequestId} and kind_class = 'review'
      and state in ('queued', 'retry_wait') and not explicit`;
}

async function runCommand(
  deps: NoteDeps,
  context: ForgeContext,
  claim: NoteClaim,
  payload: NotePayload,
  intent: { command: Command; overrides: Record<string, string> },
): Promise<Processed> {
  const note = payload.object_attributes;
  const { command, overrides } = intent;
  if (command === "pause" || command === "resume") {
    if (Object.keys(overrides).length > 0)
      return refuse(
        deps,
        context,
        claim,
        note,
        `\`${command}\` takes no overrides.`,
      );
    return commit(deps, claim, "command", (tx) =>
      setPaused(tx, claim.changeRequestId, command === "pause"),
    );
  }
  const layer = commandOverrideLayer(deps.host.commandOverrides, overrides);
  if (!layer.ok)
    return refuse(deps, context, claim, note, `Not started: ${layer.error}.`);
  const facts = await changeRequestFacts(context, payload);
  if (!facts.ok) return facts.error;
  return commit(deps, claim, "command", async (tx) => {
    await hydrate(tx, claim.changeRequestId, facts.value);
    const runId = await deps.scheduler.scheduleRun(tx, {
      changeRequestId: claim.changeRequestId,
      kind: command,
      window: "command",
      explicit: true,
      overrides,
      authorisedHeadSha: facts.value.authorisedHeadSha,
    });
    await recordTrigger(tx, runId, claim.eventId, note, "command");
  });
}

/** The note that asked for a Run; the worker reacts to it while the Run works. */
async function recordTrigger(
  tx: postgres.TransactionSql,
  runId: number,
  eventId: number,
  note: Note,
  kind: "question" | "thread_reply" | "command",
) {
  await tx`
    insert into run_trigger (run_id, event_id, discussion_id, note_id, kind)
    values (${runId}, ${eventId}, ${note.discussion_id}, ${note.id}, ${kind})`;
}

async function scheduleReply(
  deps: NoteDeps,
  context: ForgeContext,
  claim: NoteClaim,
  payload: NotePayload,
  kind: "question" | "thread_reply",
): Promise<Processed> {
  const note = payload.object_attributes;
  const facts = await changeRequestFacts(context, payload);
  if (!facts.ok) return facts.error;
  return commit(deps, claim, "scheduled", async (tx) => {
    await hydrate(tx, claim.changeRequestId, facts.value);
    const runId = await deps.scheduler.scheduleRun(tx, {
      changeRequestId: claim.changeRequestId,
      kind: "reply",
      window: "reply",
      explicit: true,
      authorisedHeadSha: facts.value.authorisedHeadSha,
    });
    await recordTrigger(tx, runId, claim.eventId, note, kind);
  });
}

const refusal =
  "Only project members with at least the Developer role can run commands.";

/**
 * Decides what one claimed Note event asks for and applies it in the
 * transaction that marks the event processed.
 */
export async function processNote(
  deps: NoteDeps,
  claim: NoteClaim,
  signal: AbortSignal,
): Promise<Processed> {
  const parsed = notePayload.safeParse(claim.payload);
  if (!parsed.success)
    return {
      kind: "failed",
      error: `unexpected Note payload: ${parsed.error.message}`,
    };
  const payload = parsed.data;
  const note = payload.object_attributes;
  const opened = await forgeContext(
    deps.sql,
    deps.forge,
    claim.changeRequestId,
    signal,
  );
  if (!opened.ok) return { kind: "retry", error: opened.error };
  const context = opened.value;
  if (context.botUsername === null)
    return { kind: "retry", error: "the Bot User's username is not known yet" };

  const intent = noteIntent({
    body: note.note,
    botUsername: context.botUsername,
    botThread: true,
  });
  if (intent.kind === "ignore") return commit(deps, claim, "ignored");
  if (intent.kind === "thread_reply") {
    const owned = await isBotThread(
      deps.sql,
      context,
      claim.changeRequestId,
      note.discussion_id,
    );
    if (!owned.ok) return owned.error;
    if (!owned.value) return commit(deps, claim, "ignored");
  }
  const level = await accessLevel(context, note.author_id);
  if (!level.ok) return level.error;
  if (intent.kind === "command") {
    if (level.value < accessLevels.developer)
      return refuse(deps, context, claim, note, refusal);
    return runCommand(deps, context, claim, payload, intent);
  }
  if (level.value < accessLevels[deps.host.replyMinRole])
    return commit(deps, claim, "ignored");
  return scheduleReply(deps, context, claim, payload, intent.kind);
}
