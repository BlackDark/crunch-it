import { noteEventChannel } from "../ingress/webhook-route.ts";
import {
  backOffNoteEvent,
  claimNoteEvent,
  defaultNoteTiming,
  failNoteEvent,
  type NoteClaim,
  type NoteTiming,
  releaseNoteEvent,
} from "./note-events.ts";
import { type NoteDeps, processNote } from "./process-note.ts";

export type { NoteTiming } from "./note-events.ts";
export type { NoteHost } from "./process-note.ts";

export type NoteWorkerDeps = NoteDeps & { owner: string; timing?: NoteTiming };

/**
 * Consumes Note events one at a time: woken by `NOTIFY` on the Note event
 * channel, with a poll for missed notifications and due backoffs.
 */
export function startNoteWorker(deps: NoteWorkerDeps) {
  const timing = deps.timing ?? defaultNoteTiming;
  const shutdown = new AbortController();
  let stopped = false;
  let notified = false;
  let wake: (() => void) | undefined;
  const listening = deps.sql.listen(noteEventChannel, () => {
    notified = true;
    wake?.();
  });

  function idle() {
    return new Promise<void>((resolve) => {
      if (notified) return resolve();
      const timer = setTimeout(done, timing.pollMs);
      function done() {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = done;
    });
  }

  async function handle(claim: NoteClaim) {
    const signal = AbortSignal.any([
      shutdown.signal,
      AbortSignal.timeout(timing.claimMs),
    ]);
    const processed = await processNote(deps, claim, signal);
    if (processed.kind === "done") return;
    if (shutdown.signal.aborted) return releaseNoteEvent(deps.sql, claim);
    console.error(`note event ${claim.eventId}: ${processed.error}`);
    if (processed.kind === "failed") await failNoteEvent(deps.sql, claim);
    else await backOffNoteEvent(deps.sql, claim, timing);
  }

  const loop = (async () => {
    await listening;
    while (!stopped) {
      notified = false;
      let claim: NoteClaim | undefined;
      try {
        claim = await claimNoteEvent(deps.sql, deps.owner, timing);
        if (claim) await handle(claim);
      } catch (error) {
        console.error(`note worker: ${(error as Error).message}`);
      }
      if (!claim && !stopped) await idle();
    }
  })();

  return {
    /** Stops claiming and hands a held event back without using an attempt. */
    async stop() {
      stopped = true;
      shutdown.abort();
      wake?.();
      await loop;
      await (await listening).unlisten();
    },
  };
}
