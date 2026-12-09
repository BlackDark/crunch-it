import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { EngineStart, RunSnapshot } from "@crunch-it/core";
import { onTestFinished } from "vitest";
import {
  type Scenario,
  type ScenarioModel,
  startScenarioModel,
} from "../engine/scenario-model.ts";
import { makeRunDir } from "./run-dir.ts";

type RunDir = ReturnType<typeof makeRunDir>;

export async function setup(
  scenario: Scenario | ((run: RunDir) => Scenario),
  start: Partial<EngineStart> = {},
  snapshot?: RunSnapshot,
) {
  const run = makeRunDir(snapshot);
  onTestFinished(() => rmSync(run.dir, { recursive: true, force: true }));
  const model = await startScenarioModel(
    typeof scenario === "function" ? scenario(run) : scenario,
  );
  onTestFinished(model.close);
  const request: EngineStart = {
    type: "start",
    version: 1,
    kind: "review",
    runDir: run.dir,
    models: model.models,
    caps: { maxTurns: 20, maxTokens: 1_000_000 },
    profile: { packageDirs: [] },
    discussionIds: [],
    simulated: true,
    ...start,
  };
  return { model, run, request, env: model.env };
}

export type ChatMessage = {
  role: string;
  content: unknown;
  tool_call_id?: string;
};

export function sentMessages(
  model: ScenarioModel,
  index: number,
): ChatMessage[] {
  const body = model.requests[index]?.body as { messages: ChatMessage[] };
  return body.messages;
}

export function toolResults(model: ScenarioModel, index: number) {
  return sentMessages(model, index)
    .filter((message) => message.role === "tool")
    .map((message) => JSON.stringify(message.content));
}

export function systemPrompt(model: ScenarioModel) {
  return JSON.stringify(sentMessages(model, 0)[0]?.content);
}

export function sentTools(model: ScenarioModel, index = 0) {
  const body = model.requests[index]?.body as {
    tools?: { function: { name: string } }[];
  };
  return (body.tools ?? []).map((tool) => tool.function.name).sort();
}

export const profileDir = fileURLToPath(
  new URL("./pi-profile", import.meta.url),
);
