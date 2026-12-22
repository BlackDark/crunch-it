import type {
  EngineModel,
  EngineStart,
  HostConfig,
  ModelError,
  Price,
  Result,
  StopReason,
  Usage,
} from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import type { AcquiredProfile } from "../profile/profile-store.ts";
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
  /** Web tools the Run's config and the host allow. */
  webTools: string[];
  /** Publishes the report; an outcome replaces the one from the stop reason. */
  finish(
    report: RunReport,
    lease: Lease,
    control: RunControl,
  ): Promise<RunOutcome | undefined>;
  release(): Promise<void>;
};

export type RoleModels = {
  review: EngineModel;
  summary: EngineModel;
  /** Takes both roles on a Run's last attempt. */
  fallback?: EngineModel;
};

export type EngineExecutionDeps = {
  sql: Sql;
  mode: HostConfig["mode"];
  /** Opens the Run directory and writes its snapshot. */
  prepare(run: ClaimedRun, signal: AbortSignal): Promise<Result<PreparedRun>>;
  models: RoleModels;
  /** Keyed by model name. */
  prices?: Record<string, Price>;
  /** Values for the child-process engine of development mode. */
  env: Record<string, string | undefined>;
  /** The runner's control socket; without it the engine runs as a child process. */
  runnerSocket?: string;
  caps: Record<"review" | "reply", EngineStart["caps"]>;
  /** The worker prices usage, so it stops the engine at the cost cap. */
  maxCostUsd?: number;
  profiles: ProfileSource;
  simulated: boolean;
};

export type ProfileSource = {
  acquire(): Promise<Result<AcquiredProfile | undefined>>;
};

/** For Runs without a Pi Profile. */
export const noProfile: ProfileSource = {
  acquire: async () => ({ ok: true, value: undefined }),
};

const emptyProfile = { packageDirs: [], agentFiles: [] };

const outcomes: Record<StopReason, RunEndState> = {
  completed: "completed",
  budget_exceeded: "budget_exceeded",
  cancelled: "cancelled",
  error: "failed",
};

function callCost(usage: Usage, price: Price | undefined) {
  if (price === undefined) return null;
  return (
    (usage.input * price.input +
      usage.output * price.output +
      usage.cachedTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite) /
    1_000_000
  );
}

function modelsFor(run: ClaimedRun, models: RoleModels) {
  const { fallback } = models;
  if (fallback === undefined || run.attempt < run.maxAttempts)
    return {
      models: { review: models.review, summary: models.summary },
      onFallback: false,
    };
  return { models: { review: fallback, summary: fallback }, onFallback: true };
}

/** Answers that the same request gets again on every attempt (`docs/config.md`, Budgets and failures). */
const permanentStatuses = new Set([400, 401, 403, 404]);

/**
 * Where a model's requests go: its base URL, or the name of a provider pi
 * knows without one, and the variable that holds its key. The worker never
 * sees key values (`docs/deployment-options.md`), so two variables count as
 * two keys.
 */
export const endpointOf = (model: EngineModel) => ({
  url: model.baseUrl ?? ("provider" in model ? model.provider : undefined),
  key: model.apiKeyEnv,
});

/**
 * A Run ended by a failed model request: the error names the hop. A request
 * the endpoint rejects is not retried; only a fallback model on another
 * endpoint or key gets one attempt.
 */
function rejectedOutcome(
  configured: RoleModels,
  used: { review: EngineModel; summary: EngineModel },
  onFallback: boolean,
  modelError: ModelError,
  message: string,
): RunOutcome {
  const { status } = modelError;
  const hop = `${onFallback ? "fallback" : modelError.role} model ${modelError.model} at ${modelError.host}`;
  const error =
    status === undefined
      ? `${hop} failed: ${message}`
      : `${hop} answered ${message}`;
  if (status === undefined || !permanentStatuses.has(status))
    return { state: "failed", stopReason: "error", error };
  const { fallback } = configured;
  const rejecting = endpointOf(used[modelError.role]);
  const other = fallback && endpointOf(fallback);
  const fallbackElsewhere =
    !onFallback &&
    other !== undefined &&
    (other.url !== rejecting.url || other.key !== rejecting.key);
  return {
    state: "failed",
    stopReason: "error",
    error,
    retry: fallbackElsewhere ? "fallback" : "never",
  };
}

function usageRecorder(
  deps: EngineExecutionDeps,
  run: ClaimedRun,
  overCap: () => void,
) {
  const writes: Promise<unknown>[] = [];
  let spent = 0;
  return {
    record(usage: Usage, fallback: boolean) {
      const cost = callCost(usage, deps.prices?.[usage.model]);
      spent += cost ?? 0;
      if (deps.maxCostUsd !== undefined && spent > deps.maxCostUsd) overCap();
      writes.push(
        deps.sql`
          insert into model_call (run_id, role, fallback, model, input_tokens,
            output_tokens, cached_tokens, cache_write_tokens, cost)
          values (${run.id}, ${usage.role}, ${fallback}, ${usage.model}, ${usage.input},
            ${usage.output}, ${usage.cachedTokens}, ${usage.cacheWriteTokens},
            ${cost})`.catch((error: Error) =>
          console.error(`model call of run ${run.id}: ${error.message}`),
        ),
      );
    },
    settled: () => Promise.all(writes),
  };
}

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
  const execute = async (
    run: ClaimedRun,
    kind: EngineStart["kind"],
    lease: Lease,
    control: RunControl,
    profile: EngineStart["profile"] = emptyProfile,
  ): Promise<RunOutcome> => {
    const prepared = await deps.prepare(run, control.signal);
    if (!prepared.ok) return { state: "failed", error: prepared.error };
    const { models, onFallback } = modelsFor(run, deps.models);
    const costCap = new AbortController();
    const usage = usageRecorder(deps, run, () => costCap.abort());
    try {
      const result = await runEngine({
        start: {
          type: "start",
          version: 1,
          kind,
          runDir: prepared.value.runDir,
          models,
          caps: kind === "reply" ? deps.caps.reply : deps.caps.review,
          profile,
          webTools: prepared.value.webTools,
          discussionIds: prepared.value.discussionIds,
          simulated: deps.simulated,
        },
        connect,
        signal: AbortSignal.any([control.signal, costCap.signal]),
        onEvent: (event) => {
          if (event.type === "usage") usage.record(event.usage, onFallback);
        },
      });
      await usage.settled();
      if (!result.ok) return { state: "failed", error: result.error };
      if (costCap.signal.aborted && !control.signal.aborted)
        Object.assign(result.value, {
          stopReason: "budget_exceeded",
          message: `cost cap of $${deps.maxCostUsd} exceeded`,
        });
      const finished = await prepared.value.finish(
        result.value,
        lease,
        control,
      );
      if (finished) return finished;
      const { stopReason, message, modelError } = result.value;
      if (stopReason === "error" && modelError)
        return rejectedOutcome(
          deps.models,
          models,
          onFallback,
          modelError,
          message,
        );
      return {
        state: outcomes[stopReason],
        stopReason: stopReason === "completed" ? undefined : stopReason,
        error:
          stopReason === "error" || stopReason === "budget_exceeded"
            ? message
            : undefined,
      };
    } finally {
      await prepared.value.release();
    }
  };
  return {
    ok: true,
    value: async (run, lease, control) => {
      const { kind } = run;
      if (kind === "cleanup") return { state: "completed" };
      const profile = await deps.profiles.acquire();
      if (!profile.ok) return { state: "failed", error: profile.error };
      try {
        await deps.sql`
          update run set profile_spec_id = ${profile.value?.specId ?? null}
          where id = ${run.id}`;
        return await execute(run, kind, lease, control, profile.value?.start);
      } finally {
        profile.value?.release();
      }
    },
  };
}
