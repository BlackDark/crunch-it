import { useQuery } from "@tanstack/solid-query";
import { Show } from "solid-js";
import { queueQuery } from "../lib/api.ts";
import { queueReason } from "../lib/queue-reason.ts";

export const activeStates = ["queued", "retry_wait", "running", "publishing"];

/** {@link queueReason} for a Run, read from the live queue while it is active. */
export function useQueueReason(
  run: () => { id: number; state: string },
): () => { text: string; warn: boolean } | undefined {
  const active = () => activeStates.includes(run().state);
  const queue = useQuery(() => ({
    ...queueQuery(),
    enabled: active(),
    throwOnError: false,
  }));
  return () =>
    active() && queue.isSuccess ? queueReason(queue.data, run()) : undefined;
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
