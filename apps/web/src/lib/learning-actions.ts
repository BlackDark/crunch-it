import { useMutation, useQueryClient } from "@tanstack/solid-query";
import { changeLearning, type LearningAction } from "./api.ts";

/** Accept, disable or enable a Learning, then reread what it changes. */
export function useLearningAction() {
  const client = useQueryClient();
  return useMutation(() => ({
    mutationFn: (input: { id: number; action: LearningAction }) =>
      changeLearning(input.id, input.action),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["learnings"] }),
        client.invalidateQueries({ queryKey: ["overview"] }),
      ]),
  }));
}
