import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { sentMessages, setup, toolResults } from "../test-support/engine.ts";
import { sampleOpenFindings, sampleSnapshot } from "../test-support/run-dir.ts";
import { childProcess, type EngineConnection, runEngine } from "./client.ts";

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
    // The second request can arrive before the event that preceded it is read.
    await vi.waitFor(
      () => {
        expect(model.requests).toHaveLength(2);
        expect(streamed).toEqual(["usage"]);
      },
      { timeout: 15_000 },
    );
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

  it("keeps a reply submitted before an abort on its closing turn", async () => {
    const { model, request, env } = await setup(
      {
        replies: [
          {
            toolCalls: [{ name: "submit_reply", args: { text: "An answer." } }],
          },
          { text: "never sent", delayMs: 30_000 },
        ],
      },
      { kind: "reply", discussionIds: ["d-1"] },
      sampleSnapshot,
    );
    const controller = new AbortController();
    const streamed: string[] = [];

    const running = runEngine({
      start: request,
      connect: childProcess(env),
      signal: controller.signal,
      onEvent: (event) => streamed.push(event.type),
    });
    await vi.waitFor(
      () => {
        expect(model.requests).toHaveLength(2);
        expect(streamed).toContain("reply");
      },
      { timeout: 15_000 },
    );
    controller.abort();

    expect(await running).toMatchObject({
      ok: true,
      value: {
        stopReason: "cancelled",
        replies: [{ discussionId: "d-1", text: "An answer." }],
      },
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

  it("rejects a blank title, lines outside the diff hunks, and a suggestion on the old side or over the line limit", async () => {
    const finding = {
      severity: "low",
      title: "Finding",
      category: "style",
      path: "src/app.ts",
      startLine: 1,
      endLine: 1,
      message: "x",
    };
    const { model, request, env } = await setup(
      {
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
                name: "submit_finding",
                args: { ...finding, side: "new", startLine: 50, endLine: 50 },
              },
              {
                name: "resolve_finding",
                args: { findingId: "unknown", status: "fixed" },
              },
            ],
          },
          { text: "done" },
          { text: "still nothing on f-1" },
          { text: "walkthrough" },
        ],
      },
      {},
      { ...sampleSnapshot, openFindings: sampleOpenFindings },
    );

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { findings: [], resolutions: [] },
    });
    const [oldSide, tooLong, blankTitle, outside, unknown] = toolResults(
      model,
      1,
    );
    expect(oldSide).toContain("new side only");
    expect(tooLong).toContain("at most 3 lines");
    expect(blankTitle).toContain("title");
    expect(outside).toContain("Valid ranges: new: 1-3");
    expect(unknown).toContain("not an earlier Finding you were given");
  });

  it("terminates readline and preserves queued events when a grandchild holds fd 3 open past exit", async () => {
    const { request } = await setup({ replies: [{ text: "unused" }] });
    const usageEvent = JSON.stringify({
      version: 1,
      type: "usage",
      usage: {
        role: "review",
        model: "m",
        input: 10,
        output: 5,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 15,
      },
    });
    const endEvent = JSON.stringify({
      version: 1,
      type: "end",
      stopReason: "completed",
      message: "done",
    });
    const started = Date.now();
    const result = await runEngine({
      start: request,
      connect: (): { ok: true; value: EngineConnection } => {
        const child = spawn(
          "/bin/sh",
          [
            "-c",
            `sleep 2.5 >&3 & printf '%s\\n' ${JSON.stringify(usageEvent)} >&3; exit 0`,
          ],
          {
            stdio: ["pipe", "pipe", "pipe", "pipe"],
            detached: true,
          },
        );
        let settled = false;
        let exitTimer: ReturnType<typeof setTimeout> | undefined;
        const closed = new Promise<string>((resolve) => {
          const finish = (
            code: number | null,
            signal: NodeJS.Signals | null,
          ) => {
            if (settled) return;
            settled = true;
            clearTimeout(exitTimer);
            resolve(`exited ${code ?? signal}`);
          };
          child.on("close", finish);
          child.on("exit", (code, signal) => {
            exitTimer = setTimeout(() => {
              const eventStream = child.stdio[3] as Readable | null;
              // Push an unterminated final line right at cleanup to prove EOF flushes queued data.
              if (eventStream && !eventStream.readableEnded) {
                eventStream.push(endEvent);
                eventStream.push(null);
              }
              setImmediate(() => eventStream?.destroy());
              child.stdout.destroy();
              child.stderr.destroy();
              finish(code, signal);
            }, 300);
            exitTimer.unref();
          });
        });
        return {
          ok: true,
          value: {
            events: child.stdio[3] as Readable,
            kill() {
              if (child.pid !== undefined) {
                try {
                  process.kill(-child.pid, "SIGKILL");
                } catch {}
              }
            },
            closed,
          },
        };
      },
    });

    const elapsedMs = Date.now() - started;
    expect(elapsedMs).toBeGreaterThanOrEqual(250);
    expect(elapsedMs).toBeLessThan(1_800);
    expect(result).toMatchObject({
      ok: true,
      value: {
        stopReason: "completed",
        message: "done",
        usage: [{ role: "review", totalTokens: 15 }],
      },
    });
  });
});
