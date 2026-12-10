import {
  accessLevels,
  commandMarker,
  commandOverrideLayer,
  type HostConfig,
  learningsEnabled,
  noteMarker,
  type Result,
  refusalMarker,
  renderNote,
} from "@crunch-it/core";
import type postgres from "postgres";
import { z } from "zod";
import { type RunConfigHost, resolveRunConfig } from "../config/run-config.ts";
import type { Sql } from "../db/client.ts";
import type { GitlabResult } from "../forge/gitlab.ts";
import {
  learningReply,
  webLearningUrl,
} from "../learnings/learning-command.ts";
import {
  type ForgeAccess,
  type ForgeContext,
  forgeContext,
} from "../publishing/forge-context.ts";
import { learningTarget } from "../publishing/run-learnings.ts";
import { syncPausedBox } from "../publishing/status-comment.ts";
import type { RunScheduler } from "../scheduling/scheduler.ts";
import {
  finishNoteEvent,
  type NoteClaim,
  type NoteOutcome,
} from "./note-events.ts";
import {
  type Command,
  type LearningCommand,
  noteIntent,
} from "./note-intent.ts";

export type NoteHost = RunConfigHost &
  Pick<HostConfig, "commandOverrides" | "replyMinRole" | "publicUrl">;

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

/** Posts a reply in the note's Thread unless one with the marker is there. */
async function replyOnce(
  context: ForgeContext,
  note: Note,
  marker: string,
  text: string,
): Promise<Processed | undefined> {
  const notes = fromForge(
    await context.forge.notes(context.projectId, context.iid),
  );
  if (!notes.ok) return notes.error;
  const posted = notes.value.some(
    (n) => n.author.id === context.botUserId && noteMarker(n.body) === marker,
  );
  if (posted) return undefined;
  const reply = await context.forge.replyToDiscussion(
    context.projectId,
    context.iid,
    note.discussion_id,
    renderNote({ segments: [text], marker }),
  );
  if (reply.ok) return undefined;
  return reply.status === 404
    ? { kind: "failed", error: reply.error }
    : forgeFailure(reply);
}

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
  const failed = await replyOnce(
    context,
    note,
    refusalMarker(claim.eventId),
    text,
  );
  return failed ?? commit(deps, claim, "refused");
}

/**
 * Applies `pause` or `resume` and says what changed; a pause cancels queued
 * and `retry_wait` automatic Runs. Repeating either changes nothing.
 */
async function setPaused(
  tx: postgres.TransactionSql,
  changeRequestId: number,
  pause: boolean,
  by: string | null,
  bot: string,
) {
  const [row] = await tx<{ paused: boolean }[]>`
    select paused from change_request where id = ${changeRequestId} for update`;
  const review = `\`@${bot} review\``;
  const resume = `\`@${bot} resume\``;
  if (row?.paused === pause)
    return pause
      ? `Already paused: pushes do not start a Review here. ${resume} turns automatic Reviews back on.`
      : "Not paused: pushes already start a Review.";
  await tx`
    update change_request set paused = ${pause}, paused_by = ${pause ? by : null}
    where id = ${changeRequestId}`;
  if (!pause) return "Resumed: the next push starts a Review.";
  await tx`
    update run set state = 'cancelled', stop_reason = 'paused', finished_at = now()
    where change_request_id = ${changeRequestId} and kind_class = 'review'
      and state in ('queued', 'retry_wait') and not explicit`;
  return `Paused: pushes no longer start a Review here. ${review} still works; ${resume} turns automatic Reviews back on.`;
}

/**
 * Answers `pause` and `resume` in the note's Thread, like the Learning
 * commands: the change and its answer commit together, so a retried note
 * posts the stored answer once and changes nothing twice. The paused box in
 * the Status Comment is synced before the answer, so a failed answer still
 * leaves it right.
 */
async function runPauseCommand(
  deps: NoteDeps,
  context: ForgeContext,
  claim: NoteClaim,
  payload: NotePayload,
  pause: boolean,
): Promise<Processed> {
  const note = payload.object_attributes;
  const reply = await storedAnswer(deps, claim, async (tx) => ({
    refused: false,
    text: await setPaused(
      tx,
      claim.changeRequestId,
      pause,
      payload.user?.username ?? null,
      context.botUsername ?? "bot",
    ),
  }));
  if (!reply) return commit(deps, claim, "command");
  // The box first: the state has changed, so it shows even if the answer fails.
  const synced = await syncPausedBox(deps.sql, context, claim.changeRequestId);
  if (!synced.ok) return { kind: "retry", error: synced.error };
  const failed = await replyOnce(
    context,
    note,
    commandMarker(claim.eventId),
    reply.text,
  );
  if (failed) return failed;
  return commit(deps, claim, "command");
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
    return runPauseCommand(deps, context, claim, payload, command === "pause");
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
const maintainerRefusal =
  "Only project members with at least the Maintainer role can confirm, forget or reset Learnings.";

const needsMaintainer = (command: LearningCommand) =>
  command.action === "malformed"
    ? command.command !== "learn"
    : command.action === "accept" ||
      command.action === "forget" ||
      command.action === "reset";

/**
 * The answer is stored on the event in the transaction that changes the
 * Learnings, so a retry posts the same answer and changes nothing twice.
 */
async function storedAnswer(
  deps: NoteDeps,
  claim: NoteClaim,
  answer: (
    tx: postgres.TransactionSql,
  ) => Promise<{ refused: boolean; text: string }>,
) {
  return deps.sql.begin(async (tx) => {
    const [event] = await tx<{ reply: string | null }[]>`
      select reply from event
      where id = ${claim.eventId} and processed_at is null
        and claimed_by = ${claim.owner} and attempts = ${claim.attempts}
      for update`;
    if (!event) return undefined;
    if (event.reply !== null) return { refused: false, text: event.reply };
    const reply = await answer(tx);
    if (!reply.refused)
      await tx`update event set reply = ${reply.text} where id = ${claim.eventId}`;
    return reply;
  });
}

async function runLearningCommand(
  deps: NoteDeps,
  context: ForgeContext,
  claim: NoteClaim,
  payload: NotePayload,
  command: LearningCommand,
  level: number,
  signal: AbortSignal,
): Promise<Processed> {
  const note = payload.object_attributes;
  const say = (text: string) => refuse(deps, context, claim, note, text);
  const maintainer = level >= accessLevels.maintainer;
  if (level < accessLevels.developer) return say(refusal);
  if (needsMaintainer(command) && !maintainer) return say(maintainerRefusal);
  if (command.action === "malformed") return say(command.reason);
  const answer = async (text: string) =>
    (await replyOnce(context, note, commandMarker(claim.eventId), text)) ??
    commit(deps, claim, "command");
  // A retry posts the answer an earlier attempt committed, whatever the switches say now.
  const [saved] = await deps.sql<{ reply: string | null }[]>`
    select reply from event where id = ${claim.eventId}`;
  if (saved?.reply) return answer(saved.reply);
  if (!deps.host.learningsAllowed)
    return say("Learnings are disabled on this instance.");
  const mergeRequest = fromForge(
    await context.forge.mergeRequest(context.projectId, context.iid),
  );
  if (!mergeRequest.ok) return mergeRequest.error;
  const fork =
    mergeRequest.value.source_project_id !==
    mergeRequest.value.target_project_id;
  if (command.action === "learn" && fork)
    return say("Learnings cannot be created from a merge request from a fork.");
  const resolved = await resolveRunConfig(
    { host: deps.host, access: deps.forge, signal },
    context,
    mergeRequest.value,
  );
  if (!resolved.ok) return { kind: "retry", error: resolved.error };
  if (!learningsEnabled(resolved.value.config, deps.host))
    return say("Learnings are disabled for this Project.");
  const target = await learningTarget(deps.sql, context);
  const botUsername = context.botUsername ?? "";
  const reply = await storedAnswer(deps, claim, (tx) =>
    learningReply(tx, {
      target,
      command,
      actor: {
        username: payload.user?.username ?? `user ${note.author_id}`,
        maintainer,
      },
      eventId: claim.eventId,
      botUsername,
      caps: deps.host.learningCaps,
      learningUrl: webLearningUrl(deps.host, context.baseUrl),
    }),
  );
  if (!reply) return commit(deps, claim, "command");
  return reply.refused ? say(reply.text) : answer(reply.text);
}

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
  if (intent.kind === "learning")
    return runLearningCommand(
      deps,
      context,
      claim,
      payload,
      intent.command,
      level.value,
      signal,
    );
  if (level.value < accessLevels[deps.host.replyMinRole])
    return commit(deps, claim, "ignored");
  return scheduleReply(deps, context, claim, payload, intent.kind);
}
