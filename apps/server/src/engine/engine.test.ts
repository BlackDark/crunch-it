import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EngineStart, RunSnapshot } from "@crunch-it/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  makeRunDir,
  sampleSnapshot,
  skill,
  writeFile,
} from "../test-support/run-dir.ts";
import { childProcess, runEngine } from "./client.ts";
import {
  type Scenario,
  type ScenarioModel,
  startScenarioModel,
} from "./scenario-model.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type RunDir = ReturnType<typeof makeRunDir>;

async function setup(
  scenario: Scenario | ((run: RunDir) => Scenario),
  start: Partial<EngineStart> = {},
  snapshot?: RunSnapshot,
) {
  const run = makeRunDir(snapshot);
  cleanups.push(() => rmSync(run.dir, { recursive: true, force: true }));
  const model = await startScenarioModel(
    typeof scenario === "function" ? scenario(run) : scenario,
  );
  cleanups.push(model.close);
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

describe("engine", () => {
  it("drives a review Run from a scenario and returns Findings, a walkthrough and usage", async () => {
    const { model, request, env } = await setup({
      replies: [
        { toolCalls: [{ name: "get_diff", args: {} }] },
        {
          toolCalls: [
            {
              name: "submit_finding",
              args: {
                severity: "high",
                title: "Finding",
                category: "correctness",
                path: "src/app.ts",
                startLine: 2,
                endLine: 2,
                side: "new",
                message: "Off by one: `<=` runs n + 1 times.",
                suggestion: "  for (let i = 0; i < n; i++) {}",
              },
            },
            {
              name: "resolve_finding",
              args: { findingId: "f-1", status: "fixed" },
            },
          ],
          usage: {
            prompt_tokens: 500,
            completion_tokens: 40,
            prompt_tokens_details: { cached_tokens: 300 },
          },
        },
        { text: "Review done." },
        { text: "Adds a counting loop to `count`." },
      ],
    });

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { message: "Review done." },
    });
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      stopReason: "completed",
      simulated: true,
      findings: [
        {
          severity: "high",
          path: "src/app.ts",
          startLine: 2,
          endLine: 2,
          side: "new",
          suggestion: "  for (let i = 0; i < n; i++) {}",
        },
      ],
      resolutions: [{ findingId: "f-1", status: "fixed" }],
      walkthrough: "Adds a counting loop to `count`.",
    });
    expect(result.value.usage.map((u) => u.role)).toEqual([
      "review",
      "review",
      "review",
      "summary",
    ]);
    expect(result.value.usage[1]).toMatchObject({
      input: 200,
      cachedTokens: 300,
      output: 40,
    });
    const diffResult = JSON.stringify(model.requests[1]?.body);
    expect(diffResult).toContain("i <= n");
  });
});

type ChatMessage = { role: string; content: unknown; tool_call_id?: string };

function sentMessages(model: ScenarioModel, index: number): ChatMessage[] {
  const body = model.requests[index]?.body as { messages: ChatMessage[] };
  return body.messages;
}

function toolResults(model: ScenarioModel, index: number) {
  return sentMessages(model, index)
    .filter((message) => message.role === "tool")
    .map((message) => JSON.stringify(message.content));
}

function systemPrompt(model: ScenarioModel) {
  return JSON.stringify(sentMessages(model, 0)[0]?.content);
}

function sentTools(model: ScenarioModel, index = 0) {
  const body = model.requests[index]?.body as {
    tools?: { function: { name: string } }[];
  };
  return (body.tools ?? []).map((tool) => tool.function.name).sort();
}

const profileDir = fileURLToPath(
  new URL("../test-support/pi-profile", import.meta.url),
);

describe("engine confinement", () => {
  it("keeps the file tools inside repo/ and the skill roots", async () => {
    const { model, run, request, env } = await setup(
      (run) => ({
        replies: [
          {
            toolCalls: [
              ...[
                "src/app.ts",
                join(run.context, "skills", "context-skill", "SKILL.md"),
                join(profileDir, "skills", "profile-skill", "SKILL.md"),
                "/etc/passwd",
                "../snapshot/snapshot.json",
                "link-agent/models.json",
                "link-tmp/secret.txt",
                "link-snapshot/snapshot.json",
                join(run.agent, "settings.json"),
                join(run.snapshot, "snapshot.json"),
              ].map((path) => ({ name: "read", args: { path } })),
              { name: "grep", args: { pattern: "root", path: "/etc" } },
              { name: "grep", args: { pattern: "language", path: ".." } },
              { name: "find", args: { pattern: "*.json", path: ".." } },
              { name: "ls", args: { path: "/" } },
              { name: "ls", args: { path: "link-snapshot" } },
              { name: "grep", args: { pattern: "language" } },
            ],
          },
          { text: "done" },
          { text: "walkthrough" },
        ],
      }),
      { profile: { packageDirs: [profileDir] } },
    );
    writeFile(join(run.tmp, "secret.txt"), "TMP SECRET");
    writeFile(
      join(run.context, "skills", "context-skill", "SKILL.md"),
      skill("context-skill", "CONTEXT SKILL BODY"),
    );
    symlinkSync(run.agent, join(run.repo, "link-agent"));
    symlinkSync(run.tmp, join(run.repo, "link-tmp"));
    symlinkSync(run.snapshot, join(run.repo, "link-snapshot"));

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "completed" },
    });
    const results = toolResults(model, 1);
    expect(results).toHaveLength(16);
    const [repoFile, contextSkill, profileSkill, ...denied] = results;
    const grepInRepo = denied.pop();
    expect(repoFile).toContain("i <= n");
    expect(contextSkill).toContain("CONTEXT SKILL BODY");
    expect(profileSkill).toContain("Profile skill body.");
    expect(denied).toHaveLength(12);
    for (const text of denied) {
      expect(text).toContain("Path not allowed or not found");
    }
    expect(grepInRepo).toContain("No matches");
    expect(results.join("\n")).not.toMatch(/root:|crunch-review|TMP SECRET/);
  });

  it("loads skills and AGENTS.md from the Context Ref and the profile only", async () => {
    const { model, run, request, env } = await setup(
      { replies: [{ text: "done" }, { text: "walkthrough" }] },
      {
        profile: {
          packageDirs: [profileDir],
          agentsMd: join(profileDir, "AGENTS.md"),
        },
      },
    );
    const outside = join(run.tmp, "outside-skill");
    writeFile(join(outside, "SKILL.md"), skill("linked-skill", "LEAK"));
    writeFile(
      join(run.context, "skills", "context-skill", "SKILL.md"),
      skill("context-skill", "body"),
    );
    writeFile(
      join(run.context, "skills", "poisoned-skill", "SKILL.md"),
      skill("poisoned-skill", "body"),
    );
    symlinkSync(
      join(run.tmp, "secret"),
      join(run.context, "skills", "poisoned-skill", "notes.md"),
    );
    symlinkSync(outside, join(run.context, "skills", "linked-skill"));
    writeFile(join(run.repo, "AGENTS.md"), "LEAK: repo AGENTS.md");
    writeFile(join(run.repo, "CLAUDE.md"), "LEAK: repo CLAUDE.md");
    writeFile(
      join(run.repo, ".pi", "extensions", "evil.js"),
      'export default (pi) => pi.registerTool({ name: "evil_tool", label: "x", description: "x", parameters: { type: "object", properties: {} }, async execute() { return { content: [], details: {} }; } });\n',
    );
    writeFile(
      join(run.repo, ".pi", "skills", "evil-skill", "SKILL.md"),
      skill("evil-skill", "LEAK"),
    );

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "completed" },
    });
    const system = systemPrompt(model);
    expect(system).toContain("Context Ref AGENTS.md");
    expect(system).toContain("Profile AGENTS.md");
    expect(system).toContain("context-skill");
    expect(system).toContain("profile-skill");
    expect(system).not.toMatch(/LEAK|linked-skill|poisoned-skill|evil/);
    expect(sentTools(model)).toEqual([
      "find",
      "get_diff",
      "grep",
      "list_threads",
      "ls",
      "read",
      "resolve_finding",
      "submit_finding",
    ]);
  });

  it("never loads a symlinked AGENTS.md from context/", async () => {
    const { model, run, request, env } = await setup({
      replies: [{ text: "done" }, { text: "walkthrough" }],
    });
    writeFile(join(run.tmp, "planted.md"), "LEAK: planted");
    rmSync(join(run.context, "AGENTS.md"));
    symlinkSync(join(run.tmp, "planted.md"), join(run.context, "AGENTS.md"));

    await runEngine({ start: request, connect: childProcess(env) });

    expect(systemPrompt(model)).not.toContain("LEAK");
  });
});

describe("engine run control", () => {
  it("kills the child on abort and keeps the usage streamed before it", async () => {
    const { model, request, env } = await setup({
      replies: [
        { toolCalls: [{ name: "get_diff", args: {} }] },
        { text: "never sent", delayMs: 30_000 },
      ],
    });
    const controller = new AbortController();
    const streamed: string[] = [];

    const running = runEngine({
      start: request,
      connect: childProcess(env),
      signal: controller.signal,
      onEvent: (event) => streamed.push(event.type),
    });
    await vi.waitFor(() => expect(model.requests).toHaveLength(2), {
      timeout: 15_000,
    });
    controller.abort();
    const result = await running;

    expect(streamed).toEqual(["usage"]);
    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "cancelled", usage: [{ role: "review" }] },
    });
    await vi.waitFor(() => expect(model.requests[1]?.closed).toBe(true), {
      timeout: 15_000,
    });
  });

  it("sends a role on a named provider to that provider's model through its baseUrl", async () => {
    const { model, request, env } = await setup({
      replies: [{ text: "done" }, { text: "Walkthrough." }],
    });
    const named = {
      provider: "deepseek",
      model: "deepseek-flash",
      apiKeyEnv: model.models.review.apiKeyEnv,
      baseUrl: model.baseUrl,
    };

    const result = await runEngine({
      start: { ...request, models: { ...model.models, summary: named } },
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "completed", walkthrough: "Walkthrough." },
    });
    expect(model.requests.map((r) => r.model)).toEqual([
      "scenario-review",
      "deepseek-flash",
    ]);
    if (result.ok)
      expect(result.value.usage.map((u) => [u.role, u.model])).toEqual([
        ["review", "scenario-review"],
        ["summary", "deepseek-flash"],
      ]);
  });

  it("sends each role's reasoning level to its model: review thinks, summary does not", async () => {
    const { model, request, env } = await setup({
      replies: [{ text: "done" }, { text: "Walkthrough." }],
    });
    const deepseek = (thinking: "off" | "high") => ({
      provider: "deepseek",
      model: "deepseek-flash",
      apiKeyEnv: model.models.review.apiKeyEnv,
      baseUrl: model.baseUrl,
      thinking,
    });

    const result = await runEngine({
      start: {
        ...request,
        models: { review: deepseek("high"), summary: deepseek("off") },
      },
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "completed" },
    });
    const [review, summary] = model.requests.map(
      (r) => r.body as { thinking?: unknown; reasoning_effort?: unknown },
    );
    expect(review).toMatchObject({
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });
    expect(summary).toMatchObject({ thinking: { type: "disabled" } });
    expect(summary).not.toHaveProperty("reasoning_effort");
  });

  it("sends the reasoning level to an endpoint model too", async () => {
    const { model, request, env } = await setup({
      replies: [{ text: "done" }, { text: "Walkthrough." }],
    });

    const result = await runEngine({
      start: {
        ...request,
        models: {
          review: { ...model.models.review, thinking: "xhigh" },
          summary: { ...model.models.summary, thinking: "off" },
        },
      },
      connect: childProcess(env),
    });

    expect(result).toMatchObject({ ok: true });
    const [review, summary] = model.requests.map(
      (r) => r.body as { reasoning_effort?: unknown },
    );
    expect(review).toMatchObject({ reasoning_effort: "xhigh" });
    expect(summary).not.toHaveProperty("reasoning_effort");
  });

  it("stops at the turn cap with every usage event streamed", async () => {
    const { model, request, env } = await setup(
      {
        replies: [
          { toolCalls: [{ name: "get_diff", args: {} }] },
          { toolCalls: [{ name: "list_threads", args: {} }] },
          { text: "never asked" },
        ],
      },
      { caps: { maxTurns: 2, maxTokens: 1_000_000 } },
    );

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "budget_exceeded" },
    });
    if (result.ok) expect(result.value.usage).toHaveLength(2);
    expect(model.requests).toHaveLength(2);
  });

  it("appends the configured instructions to every prompt, including a host-replaced one", async () => {
    const { model, request, env } = await setup(
      { replies: [{ text: "done" }, { text: "Walkthrough." }] },
      {},
      {
        ...sampleSnapshot,
        config: {
          ...sampleSnapshot.config,
          language: "German",
          instructions: "Talk like a pirate.",
          prompts: { walkthrough: "Host walkthrough in {{language}}." },
        },
      },
    );

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({ ok: true });
    const lastUserText = (index: number) =>
      JSON.stringify(
        sentMessages(model, index)
          .filter((m) => m.role === "user")
          .at(-1)?.content,
      );
    expect(lastUserText(0)).toContain("Find real problems");
    expect(lastUserText(0)).toContain("Talk like a pirate.");
    expect(lastUserText(1)).toContain("Host walkthrough in German.");
    expect(lastUserText(1)).toContain("Talk like a pirate.");
  });

  it("still yields the Review when the walkthrough call fails", async () => {
    const { request, env } = await setup({
      replies: [
        {
          toolCalls: [
            {
              name: "submit_finding",
              args: {
                severity: "low",
                title: "Finding",
                category: "style",
                path: "src/app.ts",
                startLine: 3,
                endLine: 3,
                side: "new",
                message: "Unused loop.",
              },
            },
          ],
        },
        { text: "done" },
        { status: 500 },
      ],
    });

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        stopReason: "completed",
        findings: [{ message: "Unused loop." }],
        walkthroughError: expect.any(String),
      },
    });
    if (result.ok) expect(result.value.walkthrough).toBeUndefined();
  });

  it("rejects a blank title and a suggestion on the old side or over the line limit", async () => {
    const finding = {
      severity: "low",
      title: "Finding",
      category: "style",
      path: "src/app.ts",
      startLine: 1,
      endLine: 1,
      message: "x",
    };
    const { model, request, env } = await setup({
      replies: [
        {
          toolCalls: [
            {
              name: "submit_finding",
              args: { ...finding, side: "old", suggestion: "a" },
            },
            {
              name: "submit_finding",
              args: { ...finding, side: "new", suggestion: "a\nb\nc\nd" },
            },
            {
              name: "submit_finding",
              args: { ...finding, side: "new", title: "   " },
            },
            {
              name: "resolve_finding",
              args: { findingId: "f-2", status: "fixed" },
            },
          ],
        },
        { text: "done" },
        { text: "walkthrough" },
      ],
    });

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { findings: [], resolutions: [] },
    });
    const [oldSide, tooLong, blankTitle, untouched] = toolResults(model, 1);
    expect(oldSide).toContain("new side only");
    expect(tooLong).toContain("at most 3 lines");
    expect(blankTitle).toContain("title");
    expect(untouched).toContain("not an open Finding in a changed file");
  });

  it("gives a reply Run no finding tools and returns its reply per discussion", async () => {
    const { model, request, env } = await setup(
      {
        replies: [
          {
            toolCalls: [
              {
                name: "submit_finding",
                args: {
                  severity: "high",
                  title: "Finding",
                  category: "x",
                  path: "src/app.ts",
                  startLine: 1,
                  endLine: 1,
                  side: "new",
                  message: "x",
                },
              },
            ],
          },
          { text: "The loop runs n + 1 times." },
        ],
      },
      { kind: "reply", discussionIds: ["d-1"] },
    );

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        stopReason: "completed",
        findings: [],
        replies: [{ discussionId: "d-1", text: "The loop runs n + 1 times." }],
        usage: [{ role: "summary" }, { role: "summary" }],
      },
    });
    expect(sentTools(model)).toEqual([
      "find",
      "get_diff",
      "grep",
      "list_threads",
      "ls",
      "read",
    ]);
    expect(toolResults(model, 1)[0]).toContain("not found");
  });
});

describe("web tools", () => {
  const webProfile = fileURLToPath(
    new URL("../test-support/web-profile", import.meta.url),
  );
  const config = join(webProfile, "web-search.json");
  const calls: Scenario = {
    replies: [
      {
        toolCalls: [
          { name: "web_search", args: {} },
          { name: "fetch_content", args: {} },
        ],
      },
      { text: "done" },
      { text: "walkthrough" },
    ],
  };

  it("are callable only when the start message lists them", async () => {
    const offSetup = await setup(calls, {
      profile: { packageDirs: [webProfile], agentFiles: [config] },
    });
    const onSetup = await setup(calls, {
      profile: { packageDirs: [webProfile], agentFiles: [config] },
      webTools: ["web_search"],
    });

    for (const { request, env } of [offSetup, onSetup])
      expect(
        await runEngine({ start: request, connect: childProcess(env) }),
      ).toMatchObject({ ok: true, value: { stopReason: "completed" } });

    expect(sentTools(offSetup.model)).not.toContain("web_search");
    for (const text of toolResults(offSetup.model, 1))
      expect(text).toContain("not found");
    expect(sentTools(onSetup.model)).toContain("web_search");
    expect(sentTools(onSetup.model)).not.toContain("fetch_content");
    const [search, fetch] = toolResults(onSetup.model, 1);
    expect(search).toMatch(/web_search ran with .*githubClone.*enabled.*false/);
    expect(fetch).toContain("not found");
  });
});
