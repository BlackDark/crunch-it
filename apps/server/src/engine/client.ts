import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  type EngineCancel,
  type EngineEvent,
  type EngineStart,
  engineEventSchema,
  type Finding,
  type LearningProposal,
  type ModelError,
  type Resolution,
  type Result,
  type ReviewerGuide,
  type StopReason,
  type Usage,
} from "@crunch-it/core";

/** File descriptor of the event pipe, so extension output on stdout cannot forge an event. */
export const eventFd = 3;

const enginePath = fileURLToPath(new URL("./main.ts", import.meta.url));
const diagnosticsLimit = 4096;

export type RunReport = {
  stopReason: StopReason;
  message: string;
  /** The model request that ended the Run, when one did. */
  modelError?: ModelError;
  simulated: boolean;
  findings: Finding[];
  resolutions: Resolution[];
  replies: { discussionId: string; text: string }[];
  walkthrough?: string;
  walkthroughError?: string;
  verifyError?: string;
  incompleteCohorts: { index: number; total: number; reason: string }[];
  guide?: ReviewerGuide;
  /** Learnings the agent says it followed, each once. */
  appliedLearnings: number[];
  /** One per dismissed Finding; a later proposal replaces an earlier one. */
  proposals: LearningProposal[];
  usage: Usage[];
};

/** A live engine for one Run: its event lines, and a way to stop it. */
export type EngineConnection = {
  events: Readable;
  kill(): void;
  /** Settles once the engine is gone, with what is known about why. */
  closed: Promise<string>;
};

export type Connect = (start: EngineStart) => Result<EngineConnection>;

export type EngineRun = {
  start: EngineStart;
  connect: Connect;
  signal?: AbortSignal;
  /** Called for every event as it arrives, before the Run ends. */
  onEvent?: (event: EngineEvent) => void;
};

/** The child's whole environment; `source` only supplies the values. */
function childEnv(
  start: EngineStart,
  source: Record<string, string | undefined>,
): Result<Record<string, string>> {
  const dir = start.runDir;
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: join(dir, "tmp"),
    TMPDIR: join(dir, "tmp"),
    PI_CODING_AGENT_DIR: join(dir, "agent"),
    PI_OFFLINE: "1",
    // Bun caches transpiled files under HOME with group-unwritable modes, which the worker could not delete.
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
  };
  for (const model of Object.values(start.models)) {
    const value = source[model.apiKeyEnv];
    if (value === undefined)
      return { ok: false, error: `${model.apiKeyEnv} is not set` };
    env[model.apiKeyEnv] = value;
  }
  return { ok: true, value: env };
}

function tail(stream: Readable) {
  let text = "";
  stream.on("data", (chunk) => {
    text = (text + chunk).slice(-diagnosticsLimit);
  });
  return () => text.trim();
}

/**
 * Starts the engine as a child process with only the environment `childEnv`
 * builds from `source`. Used directly in development and by the runner's
 * supervisor.
 */
export function spawnEngine(
  start: EngineStart,
  source: Record<string, string | undefined>,
): Result<EngineConnection> {
  const env = childEnv(start, source);
  if (!env.ok) return env;
  const child = spawn(process.execPath, [enginePath], {
    cwd: join(start.runDir, "tmp"),
    env: env.value,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
    detached: true,
  });
  const stderr = tail(child.stderr);
  tail(child.stdout);
  let settled = false;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  const exited = new Promise<string>((resolve) => {
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(exitTimer);
      resolve(`engine exited with ${code ?? signal}: ${stderr()}`);
    };
    child.on("close", finish);
    // An orphaned grandchild holding an inherited pipe delays `close`; bound the wait after `exit`.
    child.on("exit", (code, signal) => {
      exitTimer = setTimeout(() => {
        const eventStream = child.stdio[eventFd] as Readable | null;
        if (eventStream && !eventStream.readableEnded) eventStream.push(null);
        // Let readline drain any queued lines from EOF before destroying the stream.
        setImmediate(() => eventStream?.destroy());
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code, signal);
      }, 500);
      exitTimer.unref();
    });
  });
  const failed = new Promise<string>((resolve) =>
    child.on("error", (error) => resolve(error.message)),
  );
  child.stdin.on("error", () => {});
  child.stdin.end(`${JSON.stringify(start)}\n`);
  return {
    ok: true,
    value: {
      events: child.stdio[eventFd] as Readable,
      kill() {
        if (child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
            return;
          } catch {
            // Process group already gone; fall through to direct kill if needed.
          }
        }
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
      },
      closed: Promise.race([exited, failed]),
    },
  };
}

export const childProcess =
  (source: Record<string, string | undefined>): Connect =>
  (start) =>
    spawnEngine(start, source);

/** Speaks the worker side of the protocol to the supervisor. */
export function streamConnection(
  streams: { input: Readable; output: Writable },
  start: EngineStart,
): EngineConnection {
  const { input, output } = streams;
  let error = "";
  const remember = (e: Error) => {
    error ||= e.message;
  };
  input.on("error", remember);
  output.on("error", remember);
  const closed = new Promise<string>((resolve) =>
    input.on("close", () =>
      resolve(error || "the runner closed the connection"),
    ),
  );
  output.write(`${JSON.stringify(start)}\n`);
  return {
    events: input,
    kill() {
      if (output.destroyed || output.writableEnded) return;
      const cancel: EngineCancel = { version: 1, type: "cancel" };
      output.end(`${JSON.stringify(cancel)}\n`);
    },
    closed,
  };
}

export const runnerSocket =
  (socketPath: string): Connect =>
  (start) => {
    const socket = createConnection(socketPath);
    return {
      ok: true,
      value: streamConnection({ input: socket, output: socket }, start),
    };
  };

/**
 * Runs the engine through `run.connect` and collects its events into a
 * report. An abort kills the engine; the usage it streamed until then stays in
 * the report.
 */
export async function runEngine(run: EngineRun): Promise<Result<RunReport>> {
  if (run.signal?.aborted) return { ok: false, error: "aborted before start" };

  const report: RunReport = {
    stopReason: "error",
    message: "",
    simulated: run.start.simulated,
    findings: [],
    resolutions: [],
    replies: [],
    incompleteCohorts: [],
    appliedLearnings: [],
    proposals: [],
    usage: [],
  };
  const connected = run.connect(run.start);
  if (!connected.ok) return connected;
  const engine = connected.value;
  let ended = false;
  let failure: string | undefined;
  const kill = (reason: StopReason, message: string) => {
    if (ended || failure !== undefined) return;
    report.stopReason = reason;
    failure = message;
    engine.kill();
  };
  const onAbort = () => kill("cancelled", "cancelled");
  run.signal?.addEventListener("abort", onAbort, { once: true });

  const apply = (event: EngineEvent) => {
    run.onEvent?.(event);
    switch (event.type) {
      case "usage":
        report.usage.push(event.usage);
        break;
      case "finding":
        report.findings.push(event.finding);
        break;
      case "resolution":
        report.resolutions.push(event.resolution);
        break;
      case "reply":
        report.replies.push({
          discussionId: event.discussionId,
          text: event.text,
        });
        break;
      case "walkthrough":
        report.walkthrough = event.text;
        break;
      case "walkthrough_failed":
        report.walkthroughError = event.error;
        break;
      case "verify_failed":
        report.verifyError = event.error;
        break;
      case "cohort_incomplete":
        report.incompleteCohorts.push({
          index: event.index,
          total: event.total,
          reason: event.reason,
        });
        break;
      case "guide":
        report.guide = event.guide;
        break;
      case "learnings_applied":
        report.appliedLearnings = [
          ...new Set([...report.appliedLearnings, ...event.ids]),
        ];
        break;
      case "learning_proposal":
        report.proposals = [
          ...report.proposals.filter(
            (p) => p.findingId !== event.proposal.findingId,
          ),
          event.proposal,
        ];
        break;
      case "end":
        ended = true;
        report.stopReason = event.stopReason;
        report.message = event.message;
        if (event.modelError) report.modelError = event.modelError;
        break;
    }
  };

  const events = createInterface({ input: engine.events });
  const closeEvents = () => events.close();
  engine.events.once("close", closeEvents);
  void engine.closed.finally(() => {
    setImmediate(closeEvents);
  });

  try {
    for await (const line of events) {
      if (failure !== undefined) break;
      const parsed = engineEventSchema.safeParse(
        (() => {
          try {
            return JSON.parse(line);
          } catch {
            return undefined;
          }
        })(),
      );
      if (!parsed.success || ended) {
        kill("error", `protocol violation: ${line.slice(0, 200)}`);
        break;
      }
      apply(parsed.data);
    }
    const closed = await engine.closed;
    if (failure !== undefined) report.message = failure;
    else if (!ended)
      report.message = `the engine stopped before it ended the Run: ${closed}`;
    return { ok: true, value: report };
  } finally {
    engine.events.off("close", closeEvents);
    events.close();
    run.signal?.removeEventListener("abort", onAbort);
    engine.kill();
  }
}
