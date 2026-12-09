import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sentTools, setup, toolResults } from "../test-support/engine.ts";
import { childProcess, runEngine } from "./client.ts";
import type { Scenario } from "./scenario-model.ts";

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
