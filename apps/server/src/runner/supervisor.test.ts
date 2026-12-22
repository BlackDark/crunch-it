import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { EngineStart } from "@crunch-it/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { runEngine, runnerSocket } from "../engine/client.ts";
import {
  type Scenario,
  scenarioKeyEnv,
  startScenarioModel,
} from "../engine/scenario-model.ts";
import { makeRunDir } from "../test-support/run-dir.ts";
import { startSupervisor } from "./supervisor.ts";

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
});
