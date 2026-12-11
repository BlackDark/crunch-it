import { useQuery } from "@tanstack/solid-query";
import { Show } from "solid-js";
import { queueQuery } from "../lib/api.ts";
import { count } from "../lib/format.ts";
import { waitingReasonLabel } from "../lib/labels.ts";
import { m } from "../paraglide/messages.js";

export const activeStates = ["queued", "retry_wait", "running", "publishing"];

/**
 * Why an active Run waits and its place in the queue, or where it runs, as
 * the Runs page says it; nothing once it ran. A Run whose worker was lost
 * keeps its state but waits in the queue, so both lists are searched
 * whatever the state.
 */
export function useQueueReason(
  run: () => { id: number; state: string },
): () => { text: string; warn: boolean } | undefined {
  const active = () => activeStates.includes(run().state);
  const queue = useQuery(() => ({
    ...queueQuery(),
    enabled: active(),
    throwOnError: false,
  }));
  return () => {
    if (!active() || !queue.isSuccess) return undefined;
    const id = run().id;
    const waiting = queue.data.waiting.find((row) => row.id === id);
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
    const running = queue.data.running.find((row) => row.id === id);
    if (!running) return undefined;
    return {
      text: running.worker
        ? m.run_on_worker({ worker: running.worker })
        : m.runs_running_subtitle(),
      warn: false,
    };
  };
}

export function QueueReason(props: {
  id: number;
  state: string;
  class?: string;
}) {
  const reason = useQueueReason(() => props);
  return (
    <Show when={reason()}>
      {(found) => (
        <span
          class={[
            props.class,
            found().warn ? "text-warning-ink" : "text-ink-2",
          ]}
        >
          {found().text}
        </span>
      )}
    </Show>
  );
}
