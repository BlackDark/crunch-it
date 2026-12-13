import { describe, expect, it } from "vitest";
import {
  gitlab,
  push,
  runReview,
  setUp,
  startRunWorker,
} from "../test-support/gitlab/merge-request.ts";

const guide = (effort: number) => ({
  effort,
  effortReason: "Every line of one file changes.",
  risk: "low",
  riskReason: "Only a text file.",
  focusFiles: ["src/app.ts"],
  tests: "no",
  testsReason: "No tests touched.",
});

const scenarioFor = (effort: number) => ({
  replies: [
    { text: "done" },
    {
      toolCalls: [{ name: "submit_reviewer_guide", args: guide(effort) }],
    },
    { text: "guide done" },
    { text: "Walkthrough." },
  ],
});

describe("Reviewer Guide on GitLab", () => {
  it("keeps one effort label, created on first use", async () => {
    const setup = await setUp();
    const labels = async () =>
      (
        await gitlab().api<{ labels: string[] }>(
          "GET",
          `projects/${setup.project.id}/merge_requests/${setup.iid}`,
        )
      ).labels;
    const worker = await startRunWorker(setup, scenarioFor(3), {
      host: { labels: { effort: true } },
    });

    expect((await runReview(setup))?.state).toBe("completed");
    expect(await labels()).toEqual(["review-effort::3"]);

    await worker.stop();
    await push(setup, "pushed\n");
    await startRunWorker(setup, scenarioFor(1), {
      host: { labels: { effort: true } },
    });
    expect((await runReview(setup))?.state).toBe("completed");
    expect(await labels()).toEqual(["review-effort::1"]);
  });
});
