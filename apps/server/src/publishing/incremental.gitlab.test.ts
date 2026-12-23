import { describe, expect, it } from "vitest";
import {
  at,
  discussionOf,
  findingBy,
  findingRows,
  isResolved,
  lastReviewed,
  mergeTargetIntoSource,
  resolve,
  review,
  setResolved,
  statusBody,
  toolResults,
} from "../test-support/gitlab/incremental.ts";
import {
  botDiscussions,
  changedFile,
  gitlab,
  lines,
  mergeRequestSha,
  push,
  pushCommit,
  scheduleRun,
  settledRun,
  setUp,
  startRunWorker,
  submit,
} from "../test-support/gitlab/merge-request.ts";

describe("Incremental Review", () => {
  it("resolves the thread of a fixed Finding, keeps the others open and duplicates nothing", async () => {
    const setup = await setUp();
    await review(setup, [
      submit(at(9, "First.")),
      submit(at(10, "Second.")),
      submit(at(8, "Context.")),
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
      submit(at(8, "Context.")),
    ]);

    const rows = await findingRows(setup);
    expect(rows.map((r) => [r.message, r.state])).toEqual([
      ["First.", "fixed"],
      ["Second.", "open"],
      ["Context.", "open"],
    ]);
    const discussions = await botDiscussions(setup);
    expect(discussions).toHaveLength(3);
    const thread = await discussionOf(setup, fixedOne);
    expect(isResolved(thread)).toBe(true);
    expect(thread?.notes[0]?.body).toContain(
      `Fixed in [\`${head.slice(0, 8)}\`]`,
    );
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
    expect(sent).toContain("not an earlier Finding you were given to judge");
    const rows = await findingRows(setup);
    expect(rows.map((r) => [r.message, r.state])).toEqual([
      ["In app.", "open"],
      ["In other.", "open"],
    ]);
    for (const row of rows)
      expect(isResolved(await discussionOf(setup, row))).toBe(false);
  });

  it("marks a Finding fixed when a person resolved its thread after pushing the fix", async () => {
    const setup = await setUp();
    await review(setup, [submit(at(9, "First."))]);
    const row = await findingBy(setup, "First.");
    await push(setup, lines(changedFile.with(8, "fixed a")));
    await setResolved(setup, row, true);
    await review(setup, [resolve(row.id, "fixed")]);

    expect((await findingBy(setup, "First.")).state).toBe("fixed");
    const thread = await discussionOf(setup, row);
    expect(isResolved(thread)).toBe(true);
    expect(thread?.notes[0]?.body).toContain("Fixed in [");
  });

  it("settles the Findings of a file the merge request no longer changes, without the engine", async () => {
    const setup = await setUp();
    const file_path = "src/other.ts";
    await pushCommit(setup, {
      actions: [{ action: "create", file_path, content: lines(["one"]) }],
    });
    await review(setup, [submit(at(1, "In other.", { path: file_path }))]);
    const row = await findingBy(setup, "In other.");

    await pushCommit(setup, { actions: [{ action: "delete", file_path }] });
    const second = await review(setup, []);

    expect(second.requests).toEqual([]);
    expect((await findingBy(setup, "In other.")).state).toBe("fixed");
    const thread = await discussionOf(setup, row);
    expect(isResolved(thread)).toBe(true);
    expect(thread?.notes[0]?.body).toContain("Fixed in [");
    expect(await statusBody(setup)).toContain("changes were only taken back");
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
