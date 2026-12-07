import type {
  EngineStart,
  HostConfig,
  Result,
  StopReason,
} from "@crunch-it/core";
import type {
  ClaimedRun,
  Lease,
  RunControl,
  RunEndState,
  RunExecution,
  RunOutcome,
} from "../scheduling/worker.ts";
import { type RunReport, runEngine } from "./client.ts";

export type PreparedRun = {
  runDir: string;
  /** The Threads a reply Run answers. */
  discussionIds: string[];
  /** Publishes the report; an outcome replaces the one from the stop reason. */
  finish(
    report: RunReport,
    lease: Lease,
    control: RunControl,
  ): Promise<RunOutcome | undefined>;
  release(): Promise<void>;
};

export type EngineExecutionDeps = {
  mode: HostConfig["mode"];
  /** Opens the Run directory and writes its snapshot. */
  prepare(run: ClaimedRun, signal: AbortSignal): Promise<Result<PreparedRun>>;
  models: EngineStart["models"];
  env: Record<string, string | undefined>;
  caps: EngineStart["caps"];
  profile: EngineStart["profile"];
  simulated: boolean;
};

const outcomes: Record<StopReason, RunEndState> = {
  completed: "completed",
  budget_exceeded: "budget_exceeded",
  cancelled: "cancelled",
  error: "failed",
};

/**
 * Executes claimed Runs with the engine as a plain child process. Development
 * only: production needs the runner container (#17), which isolates the
 * engine from the worker's credentials.
 */
export function engineExecution(
  deps: EngineExecutionDeps,
): Result<RunExecution> {
  if (deps.mode === "production") {
    return {
      ok: false,
      error:
        "the engine runs as a plain child process only in development mode",
    };
  }
  return {
    ok: true,
    value: async (run, lease, control) => {
      if (run.kind === "cleanup") return { state: "completed" };
      const prepared = await deps.prepare(run, control.signal);
      if (!prepared.ok) return { state: "failed", error: prepared.error };
      try {
        const result = await runEngine({
          start: {
            type: "start",
            version: 1,
            kind: run.kind,
            runDir: prepared.value.runDir,
            models: deps.models,
            caps: deps.caps,
            profile: deps.profile,
            discussionIds: prepared.value.discussionIds,
            simulated: deps.simulated,
          },
          env: deps.env,
          signal: control.signal,
        });
        if (!result.ok) return { state: "failed", error: result.error };
        const finished = await prepared.value.finish(
          result.value,
          lease,
          control,
        );
        if (finished) return finished;
        const { stopReason, message } = result.value;
        return {
          state: outcomes[stopReason],
          stopReason: stopReason === "completed" ? undefined : stopReason,
          error: stopReason === "error" ? message : undefined,
        };
      } finally {
        await prepared.value.release();
      }
    },
  };
}
