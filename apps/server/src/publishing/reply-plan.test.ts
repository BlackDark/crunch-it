import { describe, expect, it } from "vitest";
import type { ClaimedRun, Lease } from "../scheduling/worker.ts";
import type { ForgeContext } from "./forge-context.ts";
import { publishPlan, type ReplyRunPlan, replyPlan } from "./publish-run.ts";

const report = {
  stopReason: "completed" as const,
  message: "",
  replies: [{ discussionId: "d-1", text: "Answer one." }],
  appliedLearnings: [],
};
const stopNote =
  "I stopped before I could answer this one: the reply Run reached its budget. Ask again with `@crunchbot <question>`.";

function fakeForge() {
  const posted: { discussionId: string; body: string }[] = [];
  const context = {
    projectId: 1,
    iid: 1,
    botUserId: 9,
    botUsername: "crunchbot",
    forge: {
      discussions: async () => ({ ok: true, value: [] }),
      replyToDiscussion: async (
        _project: number,
        _iid: number,
        discussionId: string,
        body: string,
      ) => {
        posted.push({ discussionId, body });
        return { ok: true, value: {} };
      },
    },
  } as unknown as ForgeContext;
  return { context, posted };
}

async function publish(plan: ReplyRunPlan) {
  const { context, posted } = fakeForge();
  const deps = {
    sql: undefined as never,
    host: {
      learningsAllowed: false,
      learningCaps: { maxActive: 1, maxActiveBytes: 1, maxPending: 1 },
      forges: [],
    },
  };
  const run = { id: 7 } as ClaimedRun;
  const lease = { verify: async () => true } as Lease;
  const { outcome } = await publishPlan(deps, context, run, plan, lease);
  return {
    outcome,
    posted: posted.map((p) => ({
      discussionId: p.discussionId,
      text: p.body.split("\n")[0],
    })),
  };
}

describe("reply plans", () => {
  it("posts the replies of a completed Run and nothing for the other triggers", async () => {
    const plan = replyPlan(report, ["d-1", "d-2"], "crunchbot");

    expect(plan).toEqual({
      kind: "reply",
      replies: report.replies,
      appliedLearnings: [],
    });
    expect(await publish(plan as ReplyRunPlan)).toEqual({
      outcome: { state: "completed" },
      posted: [{ discussionId: "d-1", text: "Answer one." }],
    });
  });

  it("posts what a capped Run answered, a stop note where it stopped, and ends budget_exceeded", async () => {
    const cap = "turn cap of 8 per discussion reached";
    const plan = replyPlan(
      { ...report, stopReason: "budget_exceeded", message: cap },
      ["d-1", "d-2", "d-3"],
      "crunchbot",
    );

    expect(await publish(plan as ReplyRunPlan)).toEqual({
      outcome: {
        state: "budget_exceeded",
        stopReason: "budget_exceeded",
        error: cap,
      },
      posted: [
        { discussionId: "d-1", text: "Answer one." },
        { discussionId: "d-2", text: stopNote },
        { discussionId: "d-3", text: stopNote },
      ],
    });
  });

  it("plans nothing for a Run that failed or answered nothing", () => {
    expect(replyPlan({ ...report, stopReason: "error" }, ["d-1"], null)).toBe(
      undefined,
    );
    expect(replyPlan({ ...report, replies: [] }, ["d-1"], null)).toBe(
      undefined,
    );
  });
});
