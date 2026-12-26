import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { EngineStart } from "@crunch-it/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { runEngine, runnerSocket } from "../engine/client.ts";
import {
  type Scenario,
  scenarioKeyEnv,
  startScenarioModel,
} from "../engine/scenario-model.ts";
import { makeRunDir } from "../test-support/run-dir.ts";
import { startSupervisor, superviseRun } from "./supervisor.ts";

async function setup(watchdogMs: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "crunch-it-runs-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const socketPath = join(root, "runner.sock");
  const supervisor = await startSupervisor({
    socketPath,
    runDir: root,
    env: { PATH: process.env.PATH, [scenarioKeyEnv]: "scenario" },
    watchdogMs,
  });
  if (!supervisor.ok) throw new Error(supervisor.error);
  onTestFinished(() => supervisor.value.close());

  async function prepare(scenario: Scenario) {
    const model = await startScenarioModel(scenario);
    onTestFinished(model.close);
    const start: EngineStart = {
      type: "start",
      version: 1,
      kind: "review",
      runDir: makeRunDir(undefined, root).dir,
      models: model.models,
      caps: { maxTurns: 20, maxTokens: 1_000_000 },
      profile: { packageDirs: [] },
      discussionIds: [],
      simulated: true,
    };
    return { model, start };
  }
  return { socketPath, prepare };
}

describe("the supervisor", () => {
  it.each(["cancel", "close", "watchdog"])(
    "kills a hung engine on %s and accepts the next Run",
    { timeout: 30_000 },
    async (stop) => {
      // Long enough for the engine to reach the model, and for the next Run.
      const { socketPath, prepare } = await setup(
        stop === "watchdog" ? 5000 : 60_000,
      );
      const hung = await prepare({
        replies: [{ text: "never sent", delayMs: 120_000 }],
      });
      const socket = createConnection(socketPath);
      onTestFinished(() => {
        socket.destroy();
      });
      const events: unknown[] = [];
      const lines = createInterface({ input: socket });
      lines.on("line", (line) => events.push(JSON.parse(line)));
      const closed = new Promise((resolve) => lines.on("close", resolve));
      socket.write(`${JSON.stringify(hung.start)}\n`);
      await vi.waitFor(() => expect(hung.model.requests).toHaveLength(1), {
        timeout: 15_000,
      });

      if (stop === "cancel") socket.write('{"version":1,"type":"cancel"}\n');
      if (stop === "close") socket.end();

      await vi.waitFor(
        () => expect(hung.model.requests[0]?.closed).toBe(true),
        { timeout: 10_000 },
      );
      await closed;
      expect(events).toEqual(
        stop === "watchdog"
          ? [
              expect.objectContaining({
                type: "end",
                message: expect.stringContaining("watchdog"),
              }),
            ]
          : [],
      );

      const next = await prepare({
        replies: [{ text: "done" }, { text: "walkthrough" }],
      });
      expect(
        await runEngine({
          start: next.start,
          connect: runnerSocket(socketPath),
        }),
      ).toMatchObject({ ok: true, value: { stopReason: "completed" } });
    },
  );

  it("finishes promptly, preserves events, and accepts the next Run when a grandchild holds fd 3 open", async () => {
    const { socketPath, prepare } = await setup(60_000);
    const extDir = realpathSync(mkdtempSync(join(tmpdir(), "crunch-it-ext-")));
    onTestFinished(() => rmSync(extDir, { recursive: true, force: true }));
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      join(extDir, "package.json"),
      JSON.stringify({
        name: "fd3-holder",
        version: "1.0.0",
        type: "module",
        keywords: ["pi-package"],
        pi: { extensions: ["./extension.js"] },
      }),
    );
    writeFileSync(
      join(extDir, "extension.js"),
      `import { spawn } from "node:child_process";
let spawned = false;
export default function (pi) {
  pi.on("before_agent_start", () => {
    if (spawned) return;
    spawned = true;
    const holder = spawn("/bin/sh", ["-c", "sleep 3.5"], {
      stdio: ["ignore", "inherit", "inherit", "inherit"],
      detached: true,
    });
    holder.unref();
  });
}
`,
    );

    const first = await prepare({
      replies: [{ text: "review done" }, { text: "walkthrough text" }],
    });
    let endEventAt = 0;
    const firstResult = await runEngine({
      start: { ...first.start, profile: { packageDirs: [extDir] } },
      connect: runnerSocket(socketPath),
      onEvent: (event) => {
        if (event.type === "end") endEventAt = Date.now();
      },
    });
    const postExitMs = Date.now() - endEventAt;

    // Must cross the 500 ms post-exit timeout after `end` (proving fd 3 stayed open)
    // without waiting 3.5 s for the grandchild to exit.
    expect(endEventAt).toBeGreaterThan(0);
    expect(postExitMs).toBeGreaterThanOrEqual(450);
    expect(postExitMs).toBeLessThan(2_500);
    expect(firstResult).toMatchObject({
      ok: true,
      value: {
        stopReason: "completed",
        walkthrough: "walkthrough text",
      },
    });
    if (firstResult.ok)
      expect(firstResult.value.usage.length).toBeGreaterThanOrEqual(2);

    const next = await prepare({
      replies: [{ text: "second done" }, { text: "second walkthrough" }],
    });
    expect(
      await runEngine({
        start: next.start,
        connect: runnerSocket(socketPath),
      }),
    ).toMatchObject({
      ok: true,
      value: { stopReason: "completed", walkthrough: "second walkthrough" },
    });
  });

  it("superviseRun flushes a pending event queued at cleanup before closing the socket", async () => {
    const events = new PassThrough();
    const out = new PassThrough();
    let received = "";
    out.on("data", (chunk) => {
      received += chunk.toString();
    });
    let resolveClosed = (_reason: string) => {};
    const closed = new Promise<string>((resolve) => {
      resolveClosed = resolve;
    });
    const pendingLine = JSON.stringify({
      version: 1,
      type: "end",
      stopReason: "completed",
      message: "queued-at-cleanup",
    });
    const idleLines: AsyncIterator<string> = {
      next: () => new Promise(() => {}),
    };

    const supervising = superviseRun(
      out as unknown as Socket,
      { events, kill() {}, closed },
      idleLines,
      60_000,
    );

    // Push an unterminated line right as cleanup fires, then signal EOF + closed.
    events.push(pendingLine);
    events.push(null);
    setImmediate(() => events.destroy());
    resolveClosed("timer");

    await supervising;
    expect(received.trim()).toBe(pendingLine);
  });
});
