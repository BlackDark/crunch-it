import {
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/solid-query";
import {
  changeLearning,
  createLearning,
  editLearning,
  type Learning,
  type LearningAction,
  type NewLearning,
  promoteLearning,
  restoreReset,
} from "./api.ts";

const mutationKey = ["learnings"];

/** A change to Learnings; afterwards the lists and counts are read again. */
function useLearningChange<I, O>(change: (input: I) => Promise<O>) {
  const client = useQueryClient();
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["learnings"] }),
      client.invalidateQueries({ queryKey: ["overview"] }),
    ]);
  return useMutation(() => ({
    mutationKey,
    // Not in `onSettled`: the mutation cache no longer counts the change as
    // pending there, while the page still shows the Learning as it was.
    mutationFn: async (input: I) => {
      try {
        return await change(input);
      } finally {
        await refresh();
      }
    },
  }));
}

/**
 * Whether a change to a Learning still runs, or one to the reset that
 * disabled it, from any page of the app. The next one waits for it: the
 * server keeps whichever write ends last, and a promoted Learning keeps its
 * id, so a late change would reach its group.
 */
export function useIsChanging() {
  const running = useMutationState(() => ({
    filters: { mutationKey, status: "pending" },
    select: (mutation) =>
      mutation.state.variables as { id?: number; resetId?: number },
  }));
  return (learning: Pick<Learning, "id" | "resetId">) =>
    running().some(
      ({ id, resetId }) =>
        id === learning.id ||
        (resetId !== undefined && resetId === learning.resetId),
    );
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
  useLearningChange((input: { resetId: number }) =>
    restoreReset(input.resetId),
  );
