import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  type EngineEvent,
  type EngineStart,
  engineEventSchema,
  type Finding,
  type Resolution,
  type Result,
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
  simulated: boolean;
  findings: Finding[];
  resolutions: Resolution[];
  replies: { discussionId: string; text: string }[];
  walkthrough?: string;
  walkthroughError?: string;
  usage: Usage[];
};

export type EngineRun = {
  start: EngineStart;
  /** Values of the variables the Run's models name; nothing else reaches the child. */
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
  /** Called for every event as it arrives, before the Run ends. */
  onEvent?: (event: EngineEvent) => void;
};

function childEnv(run: EngineRun): Result<Record<string, string>> {
  const dir = run.start.runDir;
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: join(dir, "tmp"),
    TMPDIR: join(dir, "tmp"),
    PI_CODING_AGENT_DIR: join(dir, "agent"),
    PI_OFFLINE: "1",
  };
  for (const model of Object.values(run.start.models)) {
    const value = run.env[model.apiKeyEnv];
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
 * Runs the engine as a plain child process (development only; #17 moves it
 * into the runner container) and collects its events into a report. An abort
 * kills the child; the usage it streamed until then stays in the report.
 */
export async function runEngine(run: EngineRun): Promise<Result<RunReport>> {
  const env = childEnv(run);
  if (!env.ok) return env;
  if (run.signal?.aborted) return { ok: false, error: "aborted before start" };

  const report: RunReport = {
    stopReason: "error",
    message: "",
    simulated: run.start.simulated,
    findings: [],
    resolutions: [],
    replies: [],
    usage: [],
  };
  const child = spawn(process.execPath, [enginePath], {
    cwd: join(run.start.runDir, "tmp"),
    env: env.value,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  const stderr = tail(child.stderr);
  tail(child.stdout);
  let ended = false;
  let failure: string | undefined;
  const kill = (reason: StopReason, message: string) => {
    if (ended || failure !== undefined) return;
    report.stopReason = reason;
    failure = message;
    child.kill("SIGKILL");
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
      case "end":
        ended = true;
        report.stopReason = event.stopReason;
        report.message = event.message;
        break;
    }
  };

  const events = createInterface({ input: child.stdio[eventFd] as Readable });
  const exited = new Promise<number | null>((resolve) =>
    child.on("close", (code) => resolve(code)),
  );
  const spawnError = new Promise<string>((resolve) =>
    child.on("error", (error) => resolve(error.message)),
  );
  child.stdin.end(`${JSON.stringify(run.start)}\n`);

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
    const code = await Promise.race([exited, spawnError]);
    if (failure !== undefined) report.message = failure;
    else if (!ended)
      report.message = `engine exited with ${code} before it ended the Run: ${stderr()}`;
    return { ok: true, value: report };
  } finally {
    run.signal?.removeEventListener("abort", onAbort);
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  }
}
