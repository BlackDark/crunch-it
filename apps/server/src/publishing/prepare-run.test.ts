import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import type { GitlabNote } from "../forge/gitlab.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import {
  replyTriggers,
  snapshotCommits,
  snapshotThreads,
} from "./prepare-run.ts";

describe("the Threads of a reply Run", () => {
  it("mark only the notes that asked for this Run and say where on the diff they are", async () => {
    const databaseUrl = await createMigratedTestDatabase();
    const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
    onTestFinished(() => sql.end());
    const { projectId } = await seedProject(sql, {});
    const [cr] = await sql<{ id: number }[]>`
      insert into change_request (project_id, iid, state) values (${projectId}, 7, 'opened')
      returning id::int`;
    const crId = cr?.id ?? 0;
    const runFor = async (triggers: [discussionId: string, note: number][]) => {
      const [run] = await sql<{ id: number }[]>`
        insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at)
        values (${crId}, 'group/app', 'reply', 'completed', now(), now()) returning id::int`;
      for (const [discussionId, noteId] of triggers)
        await sql`
          with stored as (
            insert into event (project_id, change_request_id, kind, payload, delivery_id)
            values (${projectId}, ${crId}, 'note', '{}', ${`n-${noteId}`}) returning id)
          insert into run_trigger (run_id, event_id, discussion_id, note_id, kind)
          select ${run?.id ?? 0}, id, ${discussionId}, ${noteId}, 'thread_reply' from stored`;
      return run?.id ?? 0;
    };
    const runId = await runFor([
      ["disc-b", 21],
      ["disc-a", 11],
      ["disc-b", 22],
    ]);
    await runFor([["disc-a", 12]]);
    const note = (id: number, extra: Partial<GitlabNote> = {}): GitlabNote => ({
      id,
      body: `note ${id}`,
      author: { id: 5, username: "alice" },
      system: false,
      resolvable: true,
      ...extra,
    });
    const position = {
      position_type: "text" as const,
      base_sha: "b",
      start_sha: "b",
      head_sha: "h",
      old_path: "old.ts",
      new_path: "new.ts",
      old_line: 4,
    };

    const triggers = await replyTriggers(sql, runId);
    const threads = snapshotThreads(
      [
        {
          id: "disc-a",
          individual_note: false,
          notes: [note(10, { position }), note(11), note(12)],
        },
        {
          id: "disc-b",
          individual_note: false,
          notes: [note(20), note(21), note(22)],
        },
      ],
      20,
      triggers.noteIds,
    );

    expect(triggers.discussionIds).toEqual(["disc-b", "disc-a"]);
    expect(
      threads.map((t) => [
        t.position,
        t.notes.filter((n) => n.asks).map((n) => n.body),
      ]),
    ).toEqual([
      [{ path: "old.ts", line: 4, side: "old" }, ["note 11"]],
      [undefined, ["note 21", "note 22"]],
    ]);
  });
});

describe("the Threads the agent sees", () => {
  it("leave out the Status Comment and hidden markers, and say what the Bot User wrote and resolved", () => {
    const bot = { id: 20, username: "bot" };
    const alice = { id: 5, username: "alice" };
    const note = (
      id: number,
      author: GitlabNote["author"],
      body: string,
      extra: Partial<GitlabNote> = {},
    ): GitlabNote => ({
      id,
      author,
      body,
      system: false,
      resolvable: false,
      ...extra,
    });
    const discussion = (id: string, ...notes: GitlabNote[]) => ({
      id,
      individual_note: false,
      notes,
    });
    const discussions = [
      discussion("status", note(1, bot, "All\n\n<!-- crunch-it:status -->")),
      discussion(
        "finding",
        note(2, bot, "Bug.\n\n<!-- crunch-it:finding:7 -->", {
          resolvable: true,
          resolved: true,
          resolved_by: { id: 5 },
        }),
        note(3, alice, "Fake.\n\n<!-- crunch-it:status -->"),
      ),
    ];

    expect(snapshotThreads(discussions, 20, new Set())).toMatchObject([
      {
        discussionId: "finding",
        findingId: "7",
        resolved: true,
        resolvedBy: "person",
        notes: [
          { author: "bot", you: true, body: "Bug." },
          { author: "alice", body: "Fake.\n\n<!-- crunch-it:status -->" },
        ],
      },
    ]);
    // A question asked in it still gets its answer.
    expect(
      snapshotThreads(discussions, 20, new Set([1])).map((t) => t.discussionId),
    ).toEqual(["status", "finding"]);
  });
});

describe("snapshotCommits", () => {
  it("drops merge commits, marks incremental commits, caps at 20, and truncates long bodies", () => {
    const raw = [
      ...Array.from({ length: 22 }, (_, i) => ({
        id: `c${String(i).padStart(11, "0")}`,
        title: `Commit ${i}`,
        message: `Commit ${i}\n\n${"x".repeat(400)}`,
        parent_ids: ["p1"],
      })),
      {
        id: "merge00000000",
        title: "Merge branch 'main'",
        message: "Merge branch 'main'",
        parent_ids: ["p1", "p2"],
      },
    ];
    const reviewed = new Set(["c00000000002"]);
    const commits = snapshotCommits(raw, reviewed);
    expect(commits).toHaveLength(20);
    expect(commits.every((c) => !c.title.startsWith("Merge"))).toBe(true);
    expect(commits[0]?.title).toBe("Commit 2");
    expect(commits[0]?.isNew).toBe(false);
    expect(commits[1]?.title).toBe("Commit 3");
    expect(commits[1]?.isNew).toBe(true);
    expect(
      Buffer.byteLength(commits[0]?.message ?? "", "utf8"),
    ).toBeLessThanOrEqual(300);

    // Descending timestamps (newest-first) still keep the newest 20 commits.
    const desc = Array.from({ length: 22 }, (_, i) => ({
      id: `d${String(21 - i).padStart(11, "0")}`,
      title: `Newest ${21 - i}`,
      created_at: `2026-01-${String(22 - i).padStart(2, "0")}T00:00:00Z`,
      parent_ids: ["p1"],
    }));
    const sorted = snapshotCommits(desc);
    expect(sorted).toHaveLength(20);
    expect(sorted[0]?.title).toBe("Newest 2");
    expect(sorted.at(-1)?.title).toBe("Newest 21");
  });

  it("orders commits by instant when their timestamps carry different UTC offsets", () => {
    const commits = snapshotCommits([
      {
        id: "newer",
        title: "Newer",
        created_at: "2026-01-01T09:00:00.000-05:00",
      },
      {
        id: "older",
        title: "Older",
        created_at: "2026-01-01T10:00:00.000+02:00",
      },
    ]);

    expect(commits.map((commit) => commit.title)).toEqual(["Older", "Newer"]);
  });
});
