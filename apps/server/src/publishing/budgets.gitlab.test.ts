import { type Budgets, defaultBudgets } from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import type { Scenario } from "../engine/scenario-model.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import {
  botDiscussions,
  diffs,
  finding,
  pushCommit,
  type Setup,
  settledRun,
  setUp,
  startRunWorker,
  statusNotes,
  submit,
  type WorkerOptions,
} from "../test-support/gitlab/merge-request.ts";

const usage = (prompt: number, completion: number) => ({
  prompt_tokens: prompt,
  completion_tokens: completion,
});

const quiet = (tokens = 0): Scenario => ({
  replies: [
    { text: "done", usage: usage(tokens, 0) },
    { text: "guide done", usage: usage(0, 0) },
    { text: "Walkthrough.", usage: usage(0, 0) },
  ],
});

const price = { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 };
const priced = {
  "scenario-review": price,
  "scenario-summary": price,
};

const budgets = (caps: Partial<Budgets>): WorkerOptions => ({
  host: { budgets: { ...defaultBudgets, ...caps } },
});

async function run(
  setup: Setup,
  scenario: Scenario,
  options: WorkerOptions,
  kind: "review" | "full_review" | "reply" = "review",
) {
  const { stop, model } = await startRunWorker(setup, scenario, options);
  await setup.sql.begin((tx) =>
    createScheduler().scheduleRun(tx, {
      changeRequestId: setup.changeRequestId,
      kind,
      window: "command",
      explicit: true,
    }),
  );
  const settled = await settledRun(setup);
  await stop();
  const [row] = await setup.sql<{ stopReason: string | null }[]>`
    select stop_reason as "stopReason" from run
    where change_request_id = ${setup.changeRequestId} order by id desc limit 1`;
  return { ...settled, stopReason: row?.stopReason, requests: model.requests };
}

async function statusBody(setup: Setup) {
  const notes = await statusNotes(setup);
  expect(notes).toHaveLength(1);
  return notes[0]?.body ?? "";
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

describe("size caps", () => {
  it("skips a 5 MB single-line file by the byte cap and reviews the rest", async () => {
    const setup = await setUp();
    await pushCommit(setup, {
      actions: [
        {
          action: "create",
          file_path: "big.txt",
          content: "x".repeat(5 * 1024 * 1024),
        },
      ],
    });
    const reviewed = await run(setup, quiet(), {});
    expect(reviewed).toMatchObject({ state: "completed", error: null });
    expect(JSON.stringify(reviewed.requests)).not.toContain("big.txt");
    expect(await statusBody(setup)).toContain(
      "`big.txt` is over GitLab's diff size limit, and its diff in the checkout is binary or over the cap of 2,000,000 bytes, so this Review skips it.",
    );
  });

  it("reviews a file over GitLab's diff limit from the checkout; GitLab takes no position on it", async () => {
    const setup = await setUp();
    const content = Array.from(
      { length: 6000 },
      (_, i) => `key${i}: ${"v".repeat(60)}`,
    ).join("\n");
    await pushCommit(setup, {
      actions: [{ action: "create", file_path: "big.yaml", content }],
    });
    const compared = (await diffs(setup)).diffs.find(
      (d) => d.new_path === "big.yaml",
    );
    expect(compared).toMatchObject({ diff: "", collapsed: true });
    const reviewed = await run(
      setup,
      {
        replies: [
          {
            toolCalls: [
              submit(finding({ path: "big.yaml", message: "In big." })),
            ],
          },
          ...quiet().replies,
        ],
      },
      {},
    );
    expect(reviewed).toMatchObject({ state: "completed", error: null });
    const [discussion] = await botDiscussions(setup);
    expect(discussion?.notes[0]?.position).toBeUndefined();
    expect(discussion?.notes[0]?.body).toContain(
      "`big.yaml` line 9 (new side)",
    );
  });

  it("skips a change over the size cap with a notice; a full review overrides it but never the hard byte ceiling", async () => {
    const setup = await setUp();
    const capped = await run(setup, quiet(), budgets({ maxLines: 3 }));
    expect(capped).toMatchObject({ state: "skipped", stopReason: "size_cap" });
    expect(await statusBody(setup)).toContain(
      "The change has 4 changed lines, over the cap of 3, so it is not reviewed. A `full review` command reviews it anyway.",
    );

    const full = await run(
      setup,
      quiet(),
      budgets({ maxLines: 3 }),
      "full_review",
    );
    expect(full).toMatchObject({ state: "completed", error: null });

    const ceiling = await run(
      setup,
      quiet(),
      budgets({ rawDiffMaxBytes: 100 }),
      "full_review",
    );
    expect(ceiling).toMatchObject({
      state: "skipped",
      stopReason: "diff_too_large",
    });
    expect(await statusBody(setup)).toContain(
      "The raw diff is over the hard ceiling of 100 bytes, so it is not reviewed, not even by a `full review` command.",
    );
  });
});

describe("per-Run cost cap", () => {
  it("publishes none of the Findings of a Run stopped at the cost cap", async () => {
    const setup = await setUp();
    const stopped = await run(
      setup,
      {
        replies: [
          {
            toolCalls: [submit(finding({ message: "Partial." }))],
            usage: usage(1000, 100),
          },
          { text: "done", delayMs: 5000 },
          { text: "Walkthrough." },
        ],
      },
      { ...budgets({ maxCostUsd: 0.5 }), prices: priced },
    );
    expect(stopped).toMatchObject({
      state: "budget_exceeded",
      stopReason: "budget_exceeded",
    });
    expect(await botDiscussions(setup)).toEqual([]);
    expect(
      await setup.sql`select id from finding where change_request_id = ${setup.changeRequestId}`,
    ).toHaveLength(0);
    expect(await statusBody(setup)).toContain("went over its budget");
  });
});

describe("spend caps", () => {
  it("posts one notice and starts no Run of any kind once the daily cap is reached", async () => {
    const setup = await setUp();
    const caps = budgets({ dailyTokens: 1000 });
    expect(await run(setup, quiet(2000), caps)).toMatchObject({
      state: "completed",
    });
    for (const kind of ["review", "reply"] as const) {
      const skipped = await run(setup, quiet(), caps, kind);
      expect(skipped).toMatchObject({
        state: "skipped",
        stopReason: "daily_cap",
      });
      expect(skipped.requests).toEqual([]);
    }
    expect(occurrences(await statusBody(setup), "reached its daily cap")).toBe(
      1,
    );
  });
});
