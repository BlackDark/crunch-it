import { runSnapshotSchema } from "@crunch-it/core";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import { openFindings, snapshotCommits } from "./prepare-run.ts";

describe("openFindings", () => {
  it("gives a Finding stored without a title or category a snapshot the engine accepts", async () => {
    const databaseUrl = await createMigratedTestDatabase();
    const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
    onTestFinished(() => sql.end());
    const { projectId } = await seedProject(sql, { botUserId: 20 });
    const [cr] = await sql<{ id: string }[]>`
      insert into change_request (project_id, iid, state) values (${projectId}, 7, 'opened')
      returning id`;
    const [run] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at)
      values (${cr?.id ?? 0}, 'group/app', 'review', 'completed', now(), now()) returning id`;
    await sql`
      insert into finding (change_request_id, first_run_id, severity, title,
        category, message, path, start_line, end_line, side, state)
      values (${cr?.id ?? 0}, ${run?.id ?? 0}, 'low', null, '   ', 'm',
        'a.ts', 1, 1, 'new', 'open'),
        (${cr?.id ?? 0}, ${run?.id ?? 0}, 'low', ${"\t"}, ${"\t\u00a0"}, 'm',
        'a.ts', 2, 2, 'new', 'open')`;

    const findings = await openFindings(sql, Number(cr?.id));

    expect(findings).toMatchObject([
      { title: "finding", category: "other" },
      { title: "finding", category: "other" },
    ]);
    expect(() =>
      runSnapshotSchema.shape.openFindings.parse(findings),
    ).not.toThrow();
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
