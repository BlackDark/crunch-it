import { describe, expect, it } from "vitest";
import {
  at,
  botReviewerState,
  discussionOf,
  findingBy,
  findingRows,
  isResolved,
  type Row,
  resolve,
  review,
  setResolved,
} from "../test-support/gitlab/incremental.ts";
import {
  botDiscussions,
  changedFile,
  lines,
  push,
  setUp,
  submit,
} from "../test-support/gitlab/merge-request.ts";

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
