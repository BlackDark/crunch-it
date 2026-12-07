import { describe, expect, it } from "vitest";
import { gitlabAdmin } from "../test-support/gitlab/fixture.ts";
import {
  pushChange,
  reviewerStates,
  runReview,
  setUpReview,
  startReviewWorker,
  statusNotes,
} from "../test-support/gitlab/review-run.ts";

const reviewPrice = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const summaryPrice = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };
const usage = (prompt: number, completion: number, cached = 0) => ({
  prompt_tokens: prompt,
  completion_tokens: completion,
  prompt_tokens_details: { cached_tokens: cached },
});

describe("tokens and cost in the Status Comment", () => {
  it("shows the Run's and the Change Request's totals, each model call, and a collapsed Run history; an unpriced call makes totals a lower bound", async () => {
    const setup = await setUpReview(gitlabAdmin());
    const stopPriced = await startReviewWorker(setup, {
      scenario: {
        replies: [
          { text: "done", usage: usage(1000, 200, 400) },
          { text: "Walkthrough one.", usage: usage(300, 50) },
        ],
      },
      prices: {
        "scenario-review": reviewPrice,
        "scenario-summary": summaryPrice,
      },
    });
    const first = await runReview(setup);
    expect(first.state).toBe("completed");

    const [priced] = await statusNotes(setup);
    expect(priced?.body).toContain(
      "**Cost** · this Run: $0.0053 (900 input, 250 output, 400 cached tokens) · this Change Request: $0.0053",
    );
    expect(priced?.body).toContain(
      "- review `scenario-review`: 600 input, 200 output, 400 cached tokens · $0.0049",
    );
    expect(priced?.body).toContain(
      "- summary `scenario-summary`: 300 input, 50 output, 0 cached tokens · $0.0004",
    );
    expect(priced?.body).not.toContain(">=");

    await stopPriced();
    await pushChange(setup, "pushed");
    await startReviewWorker(setup, {
      scenario: {
        replies: [
          { text: "done", usage: usage(1500, 100) },
          { text: "Walkthrough two.", usage: usage(300, 50) },
        ],
      },
      prices: { "scenario-review": reviewPrice },
    });
    const second = await runReview(setup);
    expect(second.state).toBe("completed");

    const statuses = await statusNotes(setup);
    expect(statuses).toHaveLength(1);
    const body = statuses[0]?.body ?? "";
    expect(body).toContain(
      "**Cost** · this Run: >= $0.0060 (1,800 input, 150 output, 0 cached tokens) · this Change Request: >= $0.0113",
    );
    expect(body).toContain(
      "- review `scenario-review`: 1,500 input, 100 output, 0 cached tokens · $0.0060",
    );
    expect(body).toContain(
      "- summary `scenario-summary`: 300 input, 50 output, 0 cached tokens · n/a",
    );
    const history = body.slice(body.indexOf("<summary>Run history</summary>"));
    expect(history).toContain(`- Run ${first.id} (review at \``);
    expect(history).toContain("): completed · $0.0053");
  });

  it("a permanent failure leaves an alert in the Status Comment and the previous reviewer state in GitLab", async () => {
    const setup = await setUpReview(gitlabAdmin());
    const stopWorking = await startReviewWorker(setup, {
      scenario: {
        replies: [
          {
            toolCalls: [
              {
                name: "submit_finding",
                args: {
                  severity: "high",
                  category: "correctness",
                  path: "src/app.ts",
                  startLine: 1,
                  endLine: 1,
                  side: "new",
                  message: "Breaks it.",
                },
              },
            ],
          },
          { text: "done" },
          { text: "Walkthrough." },
        ],
      },
    });
    expect((await runReview(setup)).state).toBe("completed");
    const before = await reviewerStates(setup);
    expect(before).toEqual([
      { userId: setup.bot.userId, state: "requested_changes" },
    ]);

    await stopWorking();
    await pushChange(setup, "pushed");
    await startReviewWorker(setup, {
      scenario: { replies: [] },
      models: (models) => {
        const broken = { ...models.review, baseUrl: "http://127.0.0.1:9/v1" };
        return { review: broken, summary: broken, fallback: broken };
      },
    });
    const failed = await runReview(setup);

    expect(failed).toMatchObject({ state: "failed", attempt: 3 });
    const [status] = await statusNotes(setup);
    expect(status?.body).toContain("> [!caution]");
    expect(status?.body).toContain(
      "> The Review failed after 3 attempts. The previous Verdict stays.",
    );
    expect(await reviewerStates(setup)).toEqual(before);
  });
});
