import type { Finding } from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import type { Scenario } from "../engine/scenario-model.ts";
import type { GitlabDiscussion } from "../forge/gitlab.ts";
import {
  botDiscussions,
  changedFile,
  finding,
  gitlab,
  headMoved,
  lines,
  mergeRequestSha,
  push,
  pushCommit,
  runReview,
  type Setup,
  scheduleRun,
  settledRun,
  setUp,
  startRunWorker,
  statusNotes,
  submit,
} from "../test-support/gitlab/merge-request.ts";

const resolve = (findingId: string, status: "open" | "fixed") => ({
  name: "resolve_finding",
  args: { findingId, status },
});

type ToolCall = { name: string; args: Record<string, unknown> };

const scenario = (calls: ToolCall[]): Scenario => ({
  replies: [
    ...(calls.length > 0 ? [{ toolCalls: calls }] : []),
    { text: "done" },
    { text: "Walkthrough." },
  ],
});

/** Runs one review with its own worker and scenario model. */
async function review(setup: Setup, calls: ToolCall[]) {
  const { stop, model } = await startRunWorker(setup, scenario(calls));
  const run = await runReview(setup);
  await stop();
  expect(run).toEqual({ state: "completed", error: null });
  return { requests: model.requests };
}

type Row = {
  id: string;
  state: string;
  discussionId: string | null;
  message: string;
  replaces: string | null;
};

async function findingRows(setup: Setup) {
  return setup.sql<Row[]>`
    select id::text, state, discussion_id as "discussionId", message,
      replaces_finding_id::text as replaces
    from finding where change_request_id = ${setup.changeRequestId} order by id`;
}

async function findingBy(setup: Setup, message: string) {
  const row = (await findingRows(setup)).find((r) => r.message === message);
  if (!row) throw new Error(`no Finding "${message}"`);
  return row;
}

async function lastReviewed(setup: Setup) {
  const [row] = await setup.sql<
    { sha: string | null; target: string | null }[]
  >`
    select last_reviewed_sha as sha, last_reviewed_target_branch as target
    from change_request where id = ${setup.changeRequestId}`;
  return row;
}

const isResolved = (discussion: GitlabDiscussion | undefined) =>
  discussion?.notes[0]?.resolved === true;

async function discussionOf(setup: Setup, row: Row) {
  return (await botDiscussions(setup)).find((d) => d.id === row.discussionId);
}

/** What the tools answered in the model's second request. */
function toolResults(requests: { body: unknown }[]) {
  const body = requests[1]?.body as {
    messages?: { role: string; content: unknown }[];
  };
  return (body?.messages ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content))
    .join("\n");
}

async function statusBody(setup: Setup) {
  const [status] = await statusNotes(setup);
  return status?.body ?? "";
}

async function mergeTargetIntoSource(setup: Setup) {
  const before = await mergeRequestSha(setup.project.id, setup.iid);
  const sync = await gitlab().api<{ iid: number }>(
    "POST",
    `projects/${setup.project.id}/merge_requests`,
    {
      source_branch: setup.project.defaultBranch,
      target_branch: setup.branch,
      title: "Merge the target",
    },
  );
  await expect
    .poll(
      () =>
        gitlab()
          .api(
            "PUT",
            `projects/${setup.project.id}/merge_requests/${sync.iid}/merge`,
          )
          .then(
            () => true,
            () => false,
          ),
      { timeout: 60_000, interval: 500 },
    )
    .toBe(true);
  await headMoved(setup, before);
}

async function setResolved(setup: Setup, row: Row, resolved: boolean) {
  await gitlab().api(
    "PUT",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/discussions/${row.discussionId}?resolved=${resolved}`,
  );
}

async function botReviewerState(setup: Setup) {
  const reviewers = await gitlab().api<
    { user: { id: number }; state: string }[]
  >(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/reviewers`,
  );
  return reviewers.find((r) => r.user.id === setup.bot.userId)?.state;
}

const at = (line: number, message: string, more: Partial<Finding> = {}) =>
  finding({ startLine: line, endLine: line, message, ...more });

describe("Incremental Review", () => {
  it("resolves the thread of a fixed Finding, keeps the others open and duplicates nothing", async () => {
    const setup = await setUp();
    await review(setup, [
      submit(at(9, "First.")),
      submit(at(10, "Second.")),
      submit(at(25, "Outside.")),
    ]);
    const fixedOne = await findingBy(setup, "First.");
    const kept = await findingBy(setup, "Second.");

    const fixed = changedFile.with(8, "fixed a");
    await push(setup, lines(fixed));
    const head = await mergeRequestSha(setup.project.id, setup.iid);
    await review(setup, [
      resolve(fixedOne.id, "fixed"),
      resolve(kept.id, "open"),
      submit(at(10, "Second.")),
      submit(at(25, "Outside.")),
    ]);

    const rows = await findingRows(setup);
    expect(rows.map((r) => [r.message, r.state])).toEqual([
      ["First.", "fixed"],
      ["Second.", "open"],
      ["Outside.", "open"],
    ]);
    const discussions = await botDiscussions(setup);
    expect(discussions).toHaveLength(3);
    expect(isResolved(await discussionOf(setup, fixedOne))).toBe(true);
    expect(isResolved(await discussionOf(setup, kept))).toBe(false);
    expect(await lastReviewed(setup)).toEqual({
      sha: head,
      target: setup.project.defaultBranch,
    });
  });

  it("never resolves a Finding in a file the push did not touch, and keeps an unreported Finding open", async () => {
    const setup = await setUp();
    const other = ["one", "two", "three"];
    await pushCommit(setup, {
      actions: [
        { action: "create", file_path: "src/other.ts", content: lines(other) },
      ],
    });
    await review(setup, [
      submit(at(9, "In app.")),
      submit(at(2, "In other.", { path: "src/other.ts" })),
    ]);
    const inApp = await findingBy(setup, "In app.");

    await pushCommit(setup, {
      actions: [
        {
          action: "update",
          file_path: "src/other.ts",
          content: lines(other.with(2, "four")),
        },
      ],
    });
    const second = await review(setup, [
      { name: "get_diff", args: {} },
      resolve(inApp.id, "fixed"),
    ]);

    const sent = toolResults(second.requests);
    expect(sent).toContain("+++ b/src/other.ts");
    expect(sent).not.toContain("+++ b/src/app.ts");
    expect(sent).toContain("not an open Finding in a changed file");
    const rows = await findingRows(setup);
    expect(rows.map((r) => [r.message, r.state])).toEqual([
      ["In app.", "open"],
      ["In other.", "open"],
    ]);
    for (const row of rows)
      expect(isResolved(await discussionOf(setup, row))).toBe(false);
  });

  it("reviews nothing that only came from merging the target branch into the source branch", async () => {
    const setup = await setUp();
    await review(setup, [submit(at(9, "First."))]);
    await gitlab().api(
      "POST",
      `projects/${setup.project.id}/repository/commits`,
      {
        branch: setup.project.defaultBranch,
        commit_message: "on the target",
        actions: [
          {
            action: "create",
            file_path: "src/main-only.ts",
            content: "main\n",
          },
        ],
      },
    );
    await mergeTargetIntoSource(setup);
    const merged = await mergeRequestSha(setup.project.id, setup.iid);

    const nothing = await review(setup, []);
    expect(nothing.requests).toEqual([]);
    expect(await statusBody(setup)).toContain(
      "Nothing changed in the merge request diff since the last Review",
    );
    expect((await lastReviewed(setup))?.sha).toBe(merged);

    await push(setup, lines(changedFile.with(19, "line21 again")));
    const next = await review(setup, [{ name: "get_diff", args: {} }]);
    const diff = toolResults(next.requests);
    expect(diff).toContain("+line21 again");
    expect(diff).not.toContain("changed a");
    expect(diff).not.toContain("main-only");
    expect(await botDiscussions(setup)).toHaveLength(1);
  });

  it("gives two identical bugs in one file two Findings and keeps them apart on the next Review", async () => {
    const setup = await setUp();
    const twice = changedFile.with(19, "eval(input)").with(21, "eval(input)");
    await push(setup, lines(twice));
    const bugs = [
      submit(at(20, "Unsafe eval.")),
      submit(at(22, "Unsafe eval.")),
    ];
    await review(setup, bugs);
    expect(await botDiscussions(setup)).toHaveLength(2);

    await push(setup, lines(twice.with(1, "line2 changed")));
    await review(setup, bugs);
    const rows = await findingRows(setup);
    expect(rows.map((r) => r.state)).toEqual(["open", "open"]);
    expect(await botDiscussions(setup)).toHaveLength(2);
  });

  it("falls back to a Full Review after a force push and says so", async () => {
    const setup = await setUp();
    const { diff_refs } = await gitlab().api<{
      diff_refs: { base_sha: string };
    }>("GET", `projects/${setup.project.id}/merge_requests/${setup.iid}`);
    await review(setup, [submit(at(9, "First."))]);

    await pushCommit(setup, {
      force: true,
      startSha: diff_refs.base_sha,
      actions: [
        {
          action: "update",
          file_path: "src/app.ts",
          content: lines(changedFile.with(0, "rewritten")),
        },
      ],
    });
    const full = await review(setup, [{ name: "get_diff", args: {} }]);
    const diff = toolResults(full.requests);
    expect(diff).toContain("+rewritten");
    expect(diff).toContain("+changed a");
    expect(await statusBody(setup)).toContain(
      "is no longer part of the source branch, so this is a Full Review.",
    );
  });

  it("falls back to a Full Review on the first Run after a retarget made while the merge request was a draft", async () => {
    const setup = await setUp();
    await review(setup, [submit(at(9, "First."))]);
    const other = "release";
    await gitlab().api(
      "POST",
      `projects/${setup.project.id}/repository/branches`,
      {
        branch: other,
        ref: setup.project.defaultBranch,
      },
    );
    const mergeRequest = `projects/${setup.project.id}/merge_requests/${setup.iid}`;
    await gitlab().api("PUT", mergeRequest, { title: "Draft: Change app" });
    await gitlab().api("PUT", mergeRequest, { target_branch: other });
    await gitlab().api("PUT", mergeRequest, { title: "Change app" });

    const full = await review(setup, [{ name: "get_diff", args: {} }]);
    expect(toolResults(full.requests)).toContain("+changed a");
    expect(await statusBody(setup)).toContain(
      `The target branch changed from \`${setup.project.defaultBranch}\` to \`${other}\`, so this is a Full Review.`,
    );
    expect((await lastReviewed(setup))?.target).toBe(other);
  });

  it("leaves last_reviewed_sha alone when a Run fails", async () => {
    const setup = await setUp();
    await review(setup, [submit(at(9, "First."))]);
    const reviewed = await lastReviewed(setup);
    await push(setup, lines(changedFile.with(19, "line20 changed")));

    await scheduleRun(setup);
    await setup.sql`update run set max_attempts = 1 where state = 'queued'`;
    const { stop } = await startRunWorker(setup, { replies: [] });
    expect((await settledRun(setup))?.state).toBe("failed");
    await stop();
    expect(await lastReviewed(setup)).toEqual(reviewed);
  });
});

describe("Finding lifecycle", () => {
  it("keeps a human-resolved thread dismissed and re-evaluates the Verdict without new commits; reopening the thread opens the Finding", async () => {
    const setup = await setUp();
    const blocking = submit(at(9, "Blocking.", { severity: "high" }));
    await review(setup, [blocking]);
    expect(await botReviewerState(setup)).toBe("requested_changes");
    const row = await findingBy(setup, "Blocking.");

    await setResolved(setup, row, true);
    const reevaluated = await review(setup, []);
    expect(reevaluated.requests).toEqual([]);
    expect((await findingBy(setup, "Blocking.")).state).toBe("dismissed");
    expect(await botReviewerState(setup)).toBe("reviewed");

    await push(setup, lines(changedFile.with(24, "line26 changed")));
    await review(setup, [blocking]);
    expect(await findingRows(setup)).toHaveLength(1);
    expect((await findingBy(setup, "Blocking.")).state).toBe("dismissed");
    expect(isResolved(await discussionOf(setup, row))).toBe(true);
    expect(await botReviewerState(setup)).toBe("reviewed");

    await setResolved(setup, row, false);
    await review(setup, []);
    expect((await findingBy(setup, "Blocking.")).state).toBe("open");
    expect(await botReviewerState(setup)).toBe("requested_changes");
  });

  it("opens a new Finding with a fresh thread when a fixed one returns, and keeps the old one fixed when a human unresolves its thread", async () => {
    const setup = await setUp();
    const bug = submit(at(9, "Bug."));
    await review(setup, [bug]);
    const old = await findingBy(setup, "Bug.");
    await push(setup, lines(changedFile.with(8, "fixed a")));
    await review(setup, [resolve(old.id, "fixed")]);
    expect((await findingBy(setup, "Bug.")).state).toBe("fixed");

    await push(setup, lines(changedFile));
    await review(setup, [bug]);
    const rows = await findingRows(setup);
    expect(rows.map((r) => r.state)).toEqual(["fixed", "open"]);
    const [fixed, returned] = [...rows] as [Row, Row];
    expect(returned.discussionId).not.toBe(fixed.discussionId);
    expect(isResolved(await discussionOf(setup, fixed))).toBe(true);
    expect(isResolved(await discussionOf(setup, returned))).toBe(false);

    await setResolved(setup, fixed, false);
    await review(setup, []);
    expect((await findingRows(setup)).map((r) => r.state)).toEqual([
      "fixed",
      "open",
    ]);
  });

  it("reopens a fixed Finding whose thread a human unresolves", async () => {
    const setup = await setUp();
    await review(setup, [submit(at(9, "Bug."))]);
    const row = await findingBy(setup, "Bug.");
    await push(setup, lines(changedFile.with(8, "fixed a")));
    await review(setup, [resolve(row.id, "fixed")]);

    await setResolved(setup, row, false);
    await review(setup, []);
    expect((await findingBy(setup, "Bug.")).state).toBe("open");
  });

  it("retires a dismissed Finding whose hunk changed and replaces it with a new open one", async () => {
    const setup = await setUp();
    const bug = submit(at(9, "Bug."));
    await review(setup, [bug]);
    const dismissed = await findingBy(setup, "Bug.");
    await setResolved(setup, dismissed, true);

    await push(setup, lines(changedFile.with(10, "line12 changed")));
    await review(setup, [bug]);
    const rows = await findingRows(setup);
    expect(rows.map((r) => [r.state, r.replaces])).toEqual([
      ["retired", null],
      ["open", dismissed.id],
    ]);
    expect(isResolved(await discussionOf(setup, rows[1] as Row))).toBe(false);
    expect(await botDiscussions(setup)).toHaveLength(2);
  });
});
