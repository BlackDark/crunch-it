import type { Sql } from "../db/client.ts";
import { type ForgeAccess, forgeContext } from "./forge-context.ts";
import type { MergeRequestTarget } from "./publish-review.ts";

const working = "eyes";

async function triggerNotes(sql: Sql, runId: number) {
  const rows = await sql<{ noteId: string }[]>`
    select distinct note_id::text as "noteId" from run_trigger
    where run_id = ${runId}`;
  return rows.map((row) => Number(row.noteId));
}

/** Reactions only inform: no failure, not even a thrown one, may change the Run. */
async function bestEffort(what: string, react: () => Promise<void>) {
  try {
    await react();
  } catch (error) {
    console.error(`${what}: ${(error as Error).message}`);
  }
}

/**
 * Puts 👀 on every note that asked for the Run while an attempt works on it.
 * GitLab answers 404 when the Bot User already reacted, which counts as done.
 */
export function markTriggersWorking(
  sql: Sql,
  target: MergeRequestTarget,
  runId: number,
) {
  return bestEffort("reactions", () => awardAll(sql, target, runId));
}

/** Takes the Bot User's 👀 off again when the attempt ends, however it ends. */
export function clearTriggersWorking(
  sql: Sql,
  target: MergeRequestTarget,
  runId: number,
) {
  return bestEffort("reactions", () => removeAll(sql, target, runId));
}

/**
 * Clears the reactions once an attempt ended, through a client bound to
 * `signal` (the lease), which outlives a cancelled Run's own signal.
 */
export function clearTriggersAfter(
  sql: Sql,
  forge: ForgeAccess,
  run: { id: number; changeRequestId: number },
  signal: AbortSignal,
) {
  return bestEffort("reactions", async () => {
    const context = await forgeContext(sql, forge, run.changeRequestId, signal);
    if (!context.ok) throw new Error(context.error);
    await removeAll(sql, context.value, run.id);
  });
}

async function awardAll(sql: Sql, target: MergeRequestTarget, runId: number) {
  for (const noteId of await triggerNotes(sql, runId)) {
    const awarded = await target.forge.awardNote(
      target.projectId,
      target.iid,
      noteId,
      working,
    );
    if (!awarded.ok && awarded.status !== 404)
      console.error(`reaction on note ${noteId}: ${awarded.error}`);
  }
}

async function removeAll(sql: Sql, target: MergeRequestTarget, runId: number) {
  for (const noteId of await triggerNotes(sql, runId)) {
    const awards = await target.forge.noteAwards(
      target.projectId,
      target.iid,
      noteId,
    );
    if (!awards.ok) {
      if (awards.status !== 404)
        console.error(`reactions on note ${noteId}: ${awards.error}`);
      continue;
    }
    const ours = awards.value.filter(
      (award) => award.name === working && award.user.id === target.botUserId,
    );
    for (const award of ours) {
      const removed = await target.forge.removeNoteAward(
        target.projectId,
        target.iid,
        noteId,
        award.id,
      );
      if (!removed.ok && removed.status !== 404)
        console.error(`reaction on note ${noteId}: ${removed.error}`);
    }
  }
}
