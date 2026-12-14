import type { RunStopReason } from "./stop-reasons.ts";

const retryDelaysMs = [15_000, 60_000];

export const activeRunStates = [
  "queued",
  "retry_wait",
  "running",
  "publishing",
] as const;

export const terminalRunStates = [
  "completed",
  "skipped",
  "cancelled",
  "superseded",
  "failed",
  "budget_exceeded",
] as const;

export type RunState =
  | (typeof activeRunStates)[number]
  | (typeof terminalRunStates)[number];

export type SettlingRun = {
  state: RunState;
  attempt: number;
  maxAttempts: number;
  publishAttempts: number;
  maxPublishAttempts: number;
  cancelRequested: boolean;
};

export type Transition = {
  state: RunState;
  attempt: number;
  publishAttempts: number;
  delayMs: number | null;
};

function retryDelay(attempt: number) {
  return retryDelaysMs[Math.min(attempt, retryDelaysMs.length) - 1] ?? 0;
}

export function stay(run: SettlingRun, state: RunState): Transition {
  return {
    state,
    attempt: run.attempt,
    publishAttempts: run.publishAttempts,
    delayMs: null,
  };
}

export function afterFailure(run: SettlingRun): Transition {
  if (run.cancelRequested) return stay(run, "cancelled");
  if (run.attempt >= run.maxAttempts) return stay(run, "failed");
  return {
    ...stay(run, "retry_wait"),
    attempt: run.attempt + 1,
    delayMs: retryDelay(run.attempt),
  };
}

function afterPublishError(run: SettlingRun, retryAfterMs = 0): Transition {
  return {
    ...stay(run, "publishing"),
    delayMs: Math.max(retryAfterMs, retryDelay(run.publishAttempts)),
  };
}

export function resumePublishing(run: SettlingRun): Transition {
  if (run.publishAttempts >= run.maxPublishAttempts) return stay(run, "failed");
  return {
    ...stay(run, "publishing"),
    publishAttempts: run.publishAttempts + 1,
  };
}

export type Ending =
  | {
      state:
        | "completed"
        | "skipped"
        | "failed"
        | "budget_exceeded"
        | "cancelled"
        | "superseded";
      stopReason?: RunStopReason;
      error?: string;
      /** Set when the model endpoint rejected the request (`docs/config.md`, Budgets and failures). */
      retry?: "never" | "fallback";
    }
  | { state: "publish_retry"; error: string; retryAfterMs?: number }
  | { state: "shutdown" };

/**
 * After a model request the endpoint rejected (`retry` set): no retry, or
 * straight to the last attempt, which runs on the fallback model.
 */
function afterRejected(run: SettlingRun, retry: "never" | "fallback") {
  if (retry === "never" || run.attempt >= run.maxAttempts)
    return stay(run, "failed");
  return {
    ...stay(run, "retry_wait"),
    attempt: run.maxAttempts,
    delayMs: 0,
  };
}

export function afterEnding(run: SettlingRun, ending: Ending): Transition {
  if (run.state === "publishing") {
    if (
      ending.state === "completed" ||
      ending.state === "superseded" ||
      ending.state === "budget_exceeded"
    )
      return stay(run, ending.state);
    if (ending.state === "shutdown")
      return { ...stay(run, "publishing"), delayMs: 0 };
    return afterPublishError(
      run,
      ending.state === "publish_retry" ? ending.retryAfterMs : 0,
    );
  }
  if (run.cancelRequested) return stay(run, "cancelled");
  if (ending.state === "shutdown")
    return { ...stay(run, "retry_wait"), delayMs: 0 };
  if (ending.state === "failed" && ending.retry !== undefined)
    return afterRejected(run, ending.retry);
  if (ending.state === "failed" || ending.state === "publish_retry")
    return afterFailure(run);
  return stay(run, ending.state);
}

export function isTerminal(state: RunState) {
  return !(activeRunStates as readonly string[]).includes(state);
}
