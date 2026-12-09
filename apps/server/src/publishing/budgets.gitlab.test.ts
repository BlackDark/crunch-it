import { dirname } from "node:path";
import { type Budgets, defaultBudgets } from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import type { Scenario } from "../engine/scenario-model.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import {
  botDiscussions,
  finding,
  gitlab,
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
      "`big.txt` is over GitLab's diff size limit, so this Review skips it.",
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
  it("aborts the engine mid-loop, discards its Findings and ends budget_exceeded", async () => {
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
    expect(stopped.requests).toHaveLength(1);
    expect(await botDiscussions(setup)).toEqual([]);
    expect(
      await setup.sql`select id from finding where change_request_id = ${setup.changeRequestId}`,
    ).toHaveLength(0);
    expect(await statusBody(setup)).toContain(
      "Stopped: the Run went over its budget.",
    );
  });
});

describe("daily cap", () => {
  it("posts one notice and starts no Run until the next UTC day, also for an unpriced model", async () => {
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
    const notice =
      "The Project reached its daily cap ($50.00 or 1,000 tokens of unpriced models), so no Run starts until the next UTC day.";
    expect(occurrences(await statusBody(setup), notice)).toBe(1);

    await setup.sql`
      update model_call set created_at = date_trunc('day', now() at time zone 'utc') at time zone 'utc' - interval '1 minute'`;
    expect(await run(setup, quiet(), caps)).toMatchObject({
      state: "completed",
    });
  });

  it("counts the cost of priced models", async () => {
    const setup = await setUp();
    const caps = { ...budgets({ dailyCostUsd: 1 }), prices: priced };
    expect(await run(setup, quiet(2000), caps)).toMatchObject({
      state: "completed",
    });
    expect(await run(setup, quiet(), caps)).toMatchObject({
      state: "skipped",
      stopReason: "daily_cap",
    });
  });
});

describe("group caps", () => {
  it("refuses a Run when another Project of the group spent the group's monthly cap, without counting it towards hourlyRuns", async () => {
    const setup = await setUp();
    const group = dirname(setup.project.path);
    const [other] = await setup.sql<{ id: string }[]>`
      insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
      select forge_instance_id, credential_id, 999999, ${`${group}/other`}, false
      from project where id = ${setup.projectRowId}
      returning id`;
    const [changeRequest] = await setup.sql<{ id: string }[]>`
      insert into change_request (project_id, iid) values (${other?.id ?? 0}, 1)
      returning id`;
    await setup.sql`
      with spent as (
        insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at)
        values (${changeRequest?.id ?? 0}, ${`${group}/other`}, 'review', 'completed', now(), now())
        returning id)
      insert into model_call (run_id, role, model, input_tokens, output_tokens,
        cached_tokens, cache_write_tokens, cost)
      select id, 'review', 'm', 1, 1, 0, 0, 2 from spent`;
    const forges = (monthlyCostUsd: number) => ({
      host: {
        budgets: { ...defaultBudgets, hourlyRuns: 1 },
        forges: [
          {
            kind: "gitlab" as const,
            baseUrl: gitlab().baseUrl,
            credentials: { bot: { tokenEnv: "BOT_TOKEN" } },
            projects: [],
            groups: [
              {
                group,
                credential: "bot",
                registerWebhook: false,
                includeSubgroups: false,
                budgets: { monthlyCostUsd },
              },
            ],
          },
        ],
      },
    });

    const skipped = await run(setup, quiet(), forges(1));
    expect(skipped).toMatchObject({
      state: "skipped",
      stopReason: "group_monthly_cap",
    });
    expect(skipped.requests).toEqual([]);
    expect(await statusBody(setup)).toContain(
      `The group \`${group}\` reached its monthly cap ($1.00), so no Run starts until`,
    );
    expect(await run(setup, quiet(), forges(5))).toMatchObject({
      state: "completed",
    });
  });
});

describe("hourly caps", () => {
  it("counts only Runs that entered running towards the Run cap", async () => {
    const setup = await setUp();
    const caps = budgets({ hourlyRuns: 2 });
    expect(await run(setup, quiet(), caps)).toMatchObject({
      state: "completed",
    });
    for (const state of ["skipped", "cancelled", "skipped"])
      await setup.sql`
        insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at, started_at)
        values (${setup.changeRequestId}, 'group/app', 'review', ${state}, now(), now(), now())`;
    expect(await run(setup, quiet(), caps)).toMatchObject({
      state: "completed",
    });
    expect(await run(setup, quiet(), caps)).toMatchObject({
      state: "skipped",
      stopReason: "hourly_cap",
    });
    expect(await statusBody(setup)).toContain(
      "This Change Request reached its cap of 2 Runs per hour, so no Run starts for the rest of the hour.",
    );
  });

  it("stops further Runs, questions included, once the hourly cost cap is reached", async () => {
    const setup = await setUp();
    const caps = { ...budgets({ hourlyCostUsd: 1 }), prices: priced };
    expect(await run(setup, quiet(2000), caps)).toMatchObject({
      state: "completed",
    });
    for (const kind of ["reply", "reply", "review"] as const)
      expect(await run(setup, quiet(), caps, kind)).toMatchObject({
        state: "skipped",
        stopReason: "hourly_cap",
      });
    expect(await statusBody(setup)).toContain(
      "This Change Request reached its cost cap of $1.00 per hour, so no Run starts for the rest of the hour.",
    );
  });
});
