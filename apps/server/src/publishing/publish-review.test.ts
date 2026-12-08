import { describe, expect, it } from "vitest";
import { gitlabClient } from "../forge/gitlab.ts";
import type { MergeRequestTarget } from "./publish-review.ts";
import { findingBody, resolveFixed } from "./publish-review.ts";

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
