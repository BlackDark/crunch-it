import { describe, expect, it } from "vitest";
import { gitlabClient } from "../forge/gitlab.ts";
import type { MergeRequestTarget, ReviewPlan } from "./publish-review.ts";
import { findingBody, publishReview, resolveFixed } from "./publish-review.ts";

const botUserId = 20;

type Note = {
  id: number;
  body: string;
  author: { id: number };
  resolvable: boolean;
  resolved: boolean;
  position: object | null;
};

/** A GitLab with one discussion per Finding, recording the calls the adapter makes. */
function fakeGitlab(roots: Note[]) {
  const discussions = roots.map((root, index) => ({
    id: `d${index + 1}`,
    individual_note: false,
    notes: [root],
  }));
  const calls: string[] = [];
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json" },
    });
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(
      `${method} ${url.pathname.replace(/^.*merge_requests\/\d+/, "")}${url.search}`,
    );
    if (method === "PUT" && /\/notes\/\d+$/.test(url.pathname)) {
      const id = Number(url.pathname.split("/").at(-1));
      const note = discussions.flatMap((d) => d.notes).find((n) => n.id === id);
      if (!note) return json({}, 404);
      note.body = JSON.parse(String(init?.body)).body;
      return json(note);
    }
    if (method === "PUT" && url.searchParams.get("resolved") === "true") {
      const id = url.pathname.split("/").at(-1);
      const discussion = discussions.find((d) => d.id === id);
      for (const note of discussion?.notes ?? []) note.resolved = true;
      return json(discussion);
    }
    return json(discussions);
  };
  return { discussions, calls, send };
}

const root = (id: number, position: object | null): Note => ({
  id,
  body: "original",
  author: { id: botUserId },
  resolvable: true,
  resolved: false,
  position,
});

const finding = {
  severity: "high",
  title: "Off-by-one in pagination",
  category: "bug",
  path: "src/page.py",
  startLine: 18,
  endLine: 18,
  side: "new",
  message: "Use `rows[start : start + size]`.",
  suggestion: "    return rows[start : start + size]",
} as const;

describe("resolveFixed", () => {
  it("marks a fixed Finding's note with the rocket and the fixing commit, drops its suggestion, then resolves the thread", async () => {
    const gitlab = fakeGitlab([root(11, { new_line: 18 }), root(12, null)]);
    const target: MergeRequestTarget = {
      forge: gitlabClient("https://gitlab.example.com", "t", {
        fetch: gitlab.send,
      }),
      projectId: 8,
      iid: 7,
      botUserId,
    };
    const fixed: string[] = [];

    const result = await resolveFixed(
      target,
      [
        { findingId: "1", discussionId: "d1", finding },
        { findingId: "2", discussionId: "d2" },
      ],
      {
        verify: async () => true,
        fixed: async (id) => {
          fixed.push(id);
        },
        fixedIn: {
          sha: "4f3b43efccd3",
          url: "https://gitlab.example.com/c/4f3b43ef",
        },
      },
    );

    expect(result.ok).toBe(true);
    const [anchored, legacy] = gitlab.discussions;
    expect(anchored?.notes[0]?.body).toBe(
      [
        "🚀 🟠 **Off-by-one in pagination** · high · bug",
        "Use `rows[start : start + size]`.",
        "<sub>🚀 Fixed in [`4f3b43ef`](https://gitlab.example.com/c/4f3b43ef)</sub>",
        "<!-- crunch-it:finding:1 -->",
      ].join("\n\n"),
    );
    expect(anchored?.notes[0]?.resolved).toBe(true);
    expect(legacy?.notes[0]?.body).toBe("original");
    expect(legacy?.notes[0]?.resolved).toBe(true);
    expect(fixed).toEqual(["1", "2"]);
    expect(gitlab.calls.filter((c) => c.startsWith("PUT /notes"))).toHaveLength(
      1,
    );
  });
});

describe("findingBody", () => {
  it("heads a Finding from a plan staged before titles with its category", () => {
    const { title: _, ...untitled } = finding;

    const body = findingBody(
      { id: "3", finding: untitled as typeof finding },
      true,
    );

    expect(body.split("\n")[0]).toBe("🟠 **bug** · high · bug");
  });
});

/**
 * A GitLab whose merge request reports the heads in `heads`, one per read
 * (the last repeats), with no threads yet, and the Bot User as a reviewer in
 * `botState` when given; it records every call and each `bulk_publish` body.
 */
function movingGitlab(heads: string[], botState?: string) {
  const calls: string[] = [];
  const bulkPublishes: unknown[] = [];
  let reads = 0;
  let nextDraft = 100;
  const json = (data: unknown, status = 200) =>
    new Response(status === 204 ? null : JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json" },
    });
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^.*merge_requests\/\d+/, "");
    calls.push(`${method} ${path || "/"}`);
    if (method === "GET" && path === "") {
      const sha = heads[Math.min(reads++, heads.length - 1)];
      return json({
        iid: 7,
        sha,
        diff_refs: {
          base_sha: "b".repeat(40),
          start_sha: "b".repeat(40),
          head_sha: sha,
        },
      });
    }
    if (path === "/reviewers")
      return json(
        botState ? [{ user: { id: botUserId }, state: botState }] : [],
      );
    if (path === "/draft_notes/bulk_publish")
      bulkPublishes.push(JSON.parse(String(init?.body ?? "{}")));
    if (method === "POST" && path === "/draft_notes")
      return json({ id: nextDraft++, author_id: botUserId });
    if (method === "DELETE") return json(undefined, 204);
    if (method === "POST") return json(undefined, 204);
    return json([]);
  };
  const target = {
    forge: gitlabClient("https://gitlab.example.com", "t", { fetch: send }),
    projectId: 8,
    iid: 7,
    botUserId,
    positionlessDrafts: true,
  };
  return { calls, bulkPublishes, target };
}

const pinned = "a".repeat(40);
const pushed = "c".repeat(40);
const plan: ReviewPlan = {
  headSha: pinned,
  findings: [{ id: "1", finding }],
  diffs: [],
  reviewerState: "reviewed",
};
const hooks = {
  verify: async () => true,
  bulkPublished: async () => {},
  diffRefsRetryMs: 0,
};

describe("publishReview on a head that moved", () => {
  it("drafts nothing when the head moved before the first read, and names that check", async () => {
    const gitlab = movingGitlab([pushed]);

    const published = await publishReview(gitlab.target, plan, hooks);

    expect(published).toEqual({
      ok: true,
      value: { state: "superseded", stopReason: "head_moved_before_drafts" },
    });
    expect(gitlab.calls).toEqual(["GET /discussions", "GET /"]);
  });

  it("deletes its drafts and never publishes when the head moved before bulk_publish", async () => {
    const gitlab = movingGitlab([pinned, pushed]);

    const published = await publishReview(gitlab.target, plan, hooks);

    expect(published).toEqual({
      ok: true,
      value: {
        state: "superseded",
        stopReason: "head_moved_before_bulk_publish",
      },
    });
    expect(gitlab.calls).toEqual([
      "GET /discussions",
      "GET /",
      "GET /draft_notes",
      "POST /draft_notes",
      "GET /",
      "DELETE /draft_notes/100",
    ]);
  });

  it("publishes when every read agrees with the Run's head", async () => {
    const gitlab = movingGitlab([pinned]);

    const published = await publishReview(gitlab.target, plan, hooks);

    expect(published.ok && published.value.state).toBe("published");
    expect(gitlab.calls).toContain("POST /draft_notes/bulk_publish");
  });
});

describe("publishReview with the reviewer state", () => {
  const verdictOnly: ReviewPlan = {
    ...plan,
    findings: [],
    reviewerState: "requested_changes",
  };

  it("sends the state again with drafts, which set it to review_started", async () => {
    const gitlab = movingGitlab([pinned], "requested_changes");

    const published = await publishReview(
      gitlab.target,
      { ...verdictOnly, findings: plan.findings },
      hooks,
    );

    expect(published.ok && published.value.state).toBe("published");
    expect(gitlab.bulkPublishes).toEqual([
      { reviewer_state: "requested_changes" },
    ]);
  });

  it("skips bulk_publish with no drafts and an unchanged state, and still marks it done", async () => {
    const gitlab = movingGitlab([pinned], "requested_changes");
    let marked = false;

    const published = await publishReview(gitlab.target, verdictOnly, {
      ...hooks,
      bulkPublished: async () => {
        marked = true;
      },
    });

    expect(published.ok && published.value.state).toBe("published");
    expect(gitlab.calls).not.toContain("POST /draft_notes/bulk_publish");
    expect(marked).toBe(true);
  });

  it("sends a reviewer state that differs from the Bot User's", async () => {
    const gitlab = movingGitlab([pinned], "reviewed");

    await publishReview(gitlab.target, verdictOnly, hooks);

    expect(gitlab.bulkPublishes).toEqual([
      { reviewer_state: "requested_changes" },
    ]);
  });
});
