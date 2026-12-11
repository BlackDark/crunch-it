import { m } from "../paraglide/messages.js";
import type { ActiveRuns } from "./api.ts";
import { count } from "./format.ts";
import { waitingReasonLabel } from "./labels.ts";

/**
 * Why an active Run waits and its place in the queue, or where it runs, as
 * the Runs page says it; nothing once it ran. A Run whose worker was lost
 * keeps its state but waits in the queue, so both lists are searched
 * whatever the state. A row of another state is an older snapshot than the
 * Run's own and says nothing.
 */
export function queueReason(
  queue: Pick<ActiveRuns, "waiting" | "running">,
  run: { id: number; state: string },
): { text: string; warn: boolean } | undefined {
  const same = (row: { id: number; state: string }) =>
    row.id === run.id && row.state === run.state;
  const waiting = queue.waiting.find(same);
  if (waiting)
    return {
      text: [
        waitingReasonLabel(waiting),
        ...(waiting.position === null
          ? []
          : [m.reason_place({ n: count(waiting.position) })]),
      ].join(" · "),
      warn: waiting.reason === "worker_lost",
    };
  const running = queue.running.find(same);
  if (!running) return undefined;
  return {
    text: running.worker
      ? m.run_on_worker({ worker: running.worker })
      : m.runs_running_subtitle(),
    warn: false,
  };
}
