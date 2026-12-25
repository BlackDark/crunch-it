import { useMutation, useQueryClient } from "@tanstack/solid-query";
import { m } from "../paraglide/messages.js";
import { announce } from "./announce.ts";
import { acknowledgeRun } from "./api.ts";
import { count } from "./format.ts";

/** Acknowledges Runs or takes it back; afterwards the Run lists and the Overview are read again. */
export function useAcknowledgeRuns() {
  const client = useQueryClient();
  return useMutation(() => ({
    mutationFn: async (input: { ids: number[]; acknowledged: boolean }) => {
      for (const id of input.ids) await acknowledgeRun(id, input.acknowledged);
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["runs"] }),
        client.invalidateQueries({ queryKey: ["run"] }),
        client.invalidateQueries({ queryKey: ["overview"] }),
      ]),
  }));
}

/** Tells screen readers how many Runs were acknowledged or taken back. */
export const announceAcknowledged = (runs: number, acknowledged: boolean) =>
  announce(
    acknowledged
      ? m.done_acknowledge({ count: count(runs) })
      : m.done_unacknowledge({ count: count(runs) }),
  );
