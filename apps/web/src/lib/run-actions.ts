import { useMutation, useQueryClient } from "@tanstack/solid-query";
import { acknowledgeRun } from "./api.ts";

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
