import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  sentMessages,
  sentTools,
  setup,
  toolResults,
} from "../test-support/engine.ts";
import { sampleSnapshot } from "../test-support/run-dir.ts";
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

describe("reviewer guide", () => {
  const guide = {
    effort: 2,
    effortReason: "One loop in one function.",
    focusFiles: ["src/app.ts"],
  };
  const withRows = (rows: ("effort" | "focusFiles")[]) => ({
    ...sampleSnapshot,
    config: { ...sampleSnapshot.config, reviewerGuide: rows },
  });

  it("asks for the configured rows and rejects a focus file outside the change", async () => {
    const { model, request, env } = await setup(
      {
        replies: [
          {
            toolCalls: [
              {
                name: "submit_reviewer_guide",
                args: { ...guide, focusFiles: ["src/elsewhere.ts"] },
              },
              { name: "submit_reviewer_guide", args: { effort: 2 } },
              {
                name: "submit_reviewer_guide",
                args: { ...guide, focusFiles: ["src/app.ts", "src/app.ts"] },
              },
            ],
          },
          {
            toolCalls: [
              { name: "list_changed_files", args: {} },
              { name: "submit_reviewer_guide", args: guide },
            ],
          },
          { text: "done" },
          { text: "walkthrough" },
        ],
      },
      {},
      withRows(["effort", "focusFiles"]),
    );

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({ ok: true, value: { guide } });
    expect(sentTools(model)).toEqual(
      expect.arrayContaining(["list_changed_files", "submit_reviewer_guide"]),
    );
    const [outside, missing, repeated] = toolResults(model, 1);
    expect(outside).toContain("focusFiles must be files of this change");
    expect(missing).toContain("effortReason");
    expect(repeated).toContain("focusFiles must not repeat a file");
    expect(toolResults(model, 2).at(-2)).toContain(
      JSON.stringify(sampleSnapshot.changedFiles).replaceAll('"', '\\"'),
    );
    const asked = JSON.stringify(sentMessages(model, 0).at(-1)?.content);
    expect(asked).toContain("`effort`");
    expect(asked).toContain("`focusFiles`");
    expect(asked).not.toContain("`risk`");
  });

  it("is not offered when every row is off, or only focus files are asked and every changed file is ignored", async () => {
    const offSetup = await setup(
      { replies: [{ text: "done" }, { text: "walkthrough" }] },
      {},
      withRows([]),
    );
    const noFilesSetup = await setup(
      { replies: [{ text: "done" }, { text: "walkthrough" }] },
      {},
      { ...withRows(["focusFiles"]), changedFiles: [] },
    );

    for (const { model, request, env } of [offSetup, noFilesSetup]) {
      expect(
        await runEngine({ start: request, connect: childProcess(env) }),
      ).toMatchObject({ ok: true });
      expect(sentTools(model)).not.toContain("submit_reviewer_guide");
      expect(sentTools(model)).not.toContain("list_changed_files");
      expect(JSON.stringify(sentMessages(model, 0))).not.toContain(
        "reviewer_guide",
      );
    }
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
