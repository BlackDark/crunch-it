export const retryDelaysMs = [15_000, 60_000];

export type RunState =
  | "queued"
  | "retry_wait"
  | "running"
  | "publishing"
  | "completed"
  | "skipped"
  | "cancelled"
  | "superseded"
  | "failed"
  | "budget_exceeded";

export type SettlingRun = {
  state: RunState;
  attempt: number;
  maxAttempts: number;
  cancelRequested: boolean;
};

export type Transition = {
  state: RunState;
  attempt: number;
  delayMs: number | null;
};

function retryDelay(attempt: number) {
  return retryDelaysMs[Math.min(attempt, retryDelaysMs.length) - 1] ?? 0;
}

export function stay(run: SettlingRun, state: RunState): Transition {
  return { state, attempt: run.attempt, delayMs: null };
}

export function afterFailure(run: SettlingRun): Transition {
  if (run.cancelRequested) return stay(run, "cancelled");
  if (run.attempt >= run.maxAttempts) return stay(run, "failed");
  return {
    state: "retry_wait",
    attempt: run.attempt + 1,
    delayMs: retryDelay(run.attempt),
  };
}

export function isTerminal(state: RunState) {
  return !["queued", "retry_wait", "running", "publishing"].includes(state);
}
