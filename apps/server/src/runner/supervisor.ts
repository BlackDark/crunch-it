import { realpath, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import {
  type EngineEvent,
  type EngineStart,
  engineCancelSchema,
  engineStartSchema,
  type Result,
} from "@crunch-it/core";
import { type EngineConnection, spawnEngine } from "../engine/client.ts";

export type SupervisorOptions = {
  socketPath: string;
  /** Root under which the worker creates each Run directory. */
  runDir: string;
  /** The runner's own environment; only the variables a Run names reach its engine. */
  env: Record<string, string | undefined>;
  watchdogMs: number;
};

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

const endEvent = (message: string): EngineEvent => ({
  version: 1,
  type: "end",
  stopReason: "error",
  message,
});

function refuse(socket: Socket, message: string) {
  socket.end(`${JSON.stringify(endEvent(message))}\n`);
}

async function insideRunDir(
  start: EngineStart,
  runDir: string,
): Promise<boolean> {
  const [root, dir] = await Promise.all([
    realpath(runDir).catch(() => undefined),
    realpath(start.runDir).catch(() => undefined),
  ]);
  return root !== undefined && dir !== undefined && dirname(dir) === root;
}

export async function superviseRun(
  socket: Socket,
  engine: EngineConnection,
  lines: AsyncIterator<string>,
  watchdogMs: number,
) {
  let stopped = false;
  const stop = (message?: string) => {
    if (stopped) return;
    stopped = true;
    engine.kill();
    if (message !== undefined)
      socket.write(`${JSON.stringify(endEvent(message))}\n`);
  };
  const watchdog = setTimeout(
    () => stop(`watchdog: the Run took longer than ${watchdogMs} ms`),
    watchdogMs,
  );
  socket.on("close", () => stop());
  void (async () => {
    for (;;) {
      const next = await lines.next().catch(() => ({ done: true as const }));
      if (next.done) return stop();
      if (engineCancelSchema.safeParse(parseLine(next.value)).success)
        return stop();
    }
  })();

  const engineLines = createInterface({ input: engine.events });
  const closeEngineLines = () => engineLines.close();
  engine.events.once("close", closeEngineLines);
  void engine.closed.finally(() => {
    setImmediate(closeEngineLines);
  });
  try {
    for await (const line of engineLines) {
      if (stopped) break;
      socket.write(`${line}\n`);
    }
  } finally {
    engine.events.off("close", closeEngineLines);
    engineLines.close();
  }
  await engine.closed;
  clearTimeout(watchdog);
  socket.end();
}

/**
 * Accepts one Run at a time on the control socket and runs each in a fresh
 * engine child process, which it kills on a cancel message, a closed
 * connection or the watchdog.
 */
export async function startSupervisor(
  options: SupervisorOptions,
): Promise<Result<{ close(): Promise<void> }>> {
  let busy = false;
  const server: Server = createServer(async (socket) => {
    socket.on("error", () => {});
    if (busy) return refuse(socket, "the runner is busy with another Run");
    busy = true;
    try {
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      const first = await lines.next();
      const start = engineStartSchema.safeParse(
        first.done ? undefined : parseLine(first.value),
      );
      if (!start.success)
        return refuse(socket, `invalid start message: ${start.error.message}`);
      if (!(await insideRunDir(start.data, options.runDir)))
        return refuse(socket, "the Run directory is outside runDir");
      const engine = spawnEngine(start.data, options.env);
      if (!engine.ok) return refuse(socket, engine.error);
      await superviseRun(socket, engine.value, lines, options.watchdogMs);
    } finally {
      busy = false;
    }
  });
  await rm(options.socketPath, { force: true });
  const listening = await new Promise<Result<void>>((resolve) => {
    server.once("error", (error) =>
      resolve({ ok: false, error: `control socket: ${error.message}` }),
    );
    server.listen(options.socketPath, () =>
      resolve({ ok: true, value: undefined }),
    );
  });
  if (!listening.ok) return listening;
  return {
    ok: true,
    value: {
      close: () =>
        new Promise<void>((resolve) => server.close(() => resolve())),
    },
  };
}
