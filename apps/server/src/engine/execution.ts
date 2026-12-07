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
import {
  childProcess,
  type RunReport,
  runEngine,
  runnerSocket,
} from "./client.ts";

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
  /** Values for the child-process engine of development mode. */
  env: Record<string, string | undefined>;
  /** The runner's control socket; without it the engine runs as a child process. */
  runnerSocket?: string;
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
 * Executes claimed Runs through the runner's control socket, or with the
 * engine as a plain child process in development mode, which lacks the
 * isolation of the runner container (ADR 0002).
 */
export function engineExecution(
  deps: EngineExecutionDeps,
): Result<RunExecution> {
  if (deps.runnerSocket === undefined && deps.mode === "production") {
    return {
      ok: false,
      error:
        "the engine runs as a plain child process only in development mode; set runnerSocket",
    };
  }
  const connect =
    deps.runnerSocket === undefined
      ? childProcess(deps.env)
      : runnerSocket(deps.runnerSocket);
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
          connect,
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
