import { describe, expect, it } from "vitest";
import { gitlabAdmin } from "../test-support/gitlab/fixture.ts";
import {
  pushChange,
  runReview,
  setUpReview,
  startReviewWorker,
} from "../test-support/gitlab/review-run.ts";

const guide = (effort: number) => ({
  effort,
  effortReason: "Every line of one file changes.",
  risk: "low",
  riskReason: "Only a text file.",
  focusFiles: ["src/app.ts"],
  tests: "no",
  testsReason: "No tests touched.",
});

const reviewWith = (effort: number) => ({
  scenario: {
    replies: [
      {
        toolCalls: [{ name: "submit_reviewer_guide", args: guide(effort) }],
      },
      { text: "done" },
      { text: "Walkthrough." },
    ],
  },
  host: { labels: { effort: true } },
});

describe("Reviewer Guide on GitLab", () => {
  it("keeps one effort label, created on first use", async () => {
    const setup = await setUpReview(gitlabAdmin());
    const labels = async () =>
      (
        await setup.gitlab.api<{ labels: string[] }>(
          "GET",
          `projects/${setup.project.id}/merge_requests/${setup.iid}`,
        )
      ).labels;
    const stopFirst = await startReviewWorker(setup, reviewWith(3));

    expect((await runReview(setup)).state).toBe("completed");
    expect(await labels()).toEqual(["review-effort::3"]);

    await stopFirst();
    await pushChange(setup, "pushed");
    await startReviewWorker(setup, reviewWith(1));
    expect((await runReview(setup)).state).toBe("completed");
    expect(await labels()).toEqual(["review-effort::1"]);
  });
});
