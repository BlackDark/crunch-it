import { useMutation, useQueryClient } from "@tanstack/solid-query";
import {
  changeLearning,
  createLearning,
  editLearning,
  type LearningAction,
  type NewLearning,
  promoteLearning,
  restoreReset,
} from "./api.ts";

/** A change to Learnings; afterwards the lists and counts are read again. */
function useLearningChange<I, O>(change: (input: I) => Promise<O>) {
  const client = useQueryClient();
  return useMutation(() => ({
    mutationFn: change,
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["learnings"] }),
        client.invalidateQueries({ queryKey: ["overview"] }),
      ]),
  }));
}

/** Accept, disable or enable a Learning. */
export const useLearningAction = () =>
  useLearningChange((input: { id: number; action: LearningAction }) =>
    changeLearning(input.id, input.action),
  );

export const useCreateLearning = () =>
  useLearningChange((learning: NewLearning) => createLearning(learning));

export const useEditLearning = () =>
  useLearningChange((input: { id: number; text: string }) =>
    editLearning(input.id, input.text),
  );

export const usePromoteLearning = () =>
  useLearningChange((input: { id: number; groupPath: string }) =>
    promoteLearning(input.id, input.groupPath),
  );

export const useRestoreReset = () =>
  useLearningChange((resetId: number) => restoreReset(resetId));
