import {
  type Resolution as Resolved,
  runSnapshotSchema,
} from "@crunch-it/core";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import type { GitlabDiff } from "../forge/gitlab.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import { findingsToJudge, openFindings } from "./findings-to-judge.ts";
import { stageReview } from "./publish-run.ts";

async function setup() {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  onTestFinished(() => sql.end());
  const { projectId } = await seedProject(sql, { botUserId: 20 });
  const [cr] = await sql<{ id: string }[]>`
    insert into change_request (project_id, iid, state)
    values (${projectId}, 7, 'opened') returning id`;
  const changeRequestId = Number(cr?.id);
  const run = async (state: string, plan: object | null = null) => {
    const [row] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, not_before,
        max_wait_at, plan)
      values (${changeRequestId}, 'group/app', 'review', ${state}, now(), now(),
        ${plan === null ? null : sql.json(plan as never)}) returning id`;
    return Number(row?.id);
  };
  const first = await run("completed", { kind: "review" });
  const finding = async (
    path: string,
    state = "open",
    title: string | null = path,
    category = "bug",
  ) => {
    const [row] = await sql<{ id: string }[]>`
      insert into finding (change_request_id, first_run_id, severity, title,
        category, message, path, start_line, end_line, side, state, discussion_id)
      values (${changeRequestId}, ${first}, 'low', ${title}, ${category}, 'm',
        ${path}, 1, 1, 'new', ${state}, ${`d-${path}`}) returning id`;
    return String(row?.id);
  };
  return { sql, changeRequestId, run, finding };
}

const diff = (path: string) =>
  ({ old_path: path, new_path: path }) as GitlabDiff;

/** A Forge that holds the files of two commits. */
function forgeWith(files: { head: object; base: object }) {
  const read = async (
    _project: unknown,
    path: string,
    ref: "head" | "base",
  ) => {
    const value = (files[ref] as Record<string, string>)[path];
    return value === undefined
      ? { ok: false, status: 404, error: "not found" }
      : { ok: true, value };
  };
  return { projectId: 8, forge: { fileRaw: read } } as never;
}

const refs = { headSha: "head", baseSha: "base" };

describe("the open Findings", () => {
  it("get a title and category the engine accepts when they were stored without", async () => {
    const s = await setup();
    await s.finding("a.ts", "open", null, "   ");
    await s.finding("b.ts", "open", "\t", "\t\u00a0");

    const findings = await openFindings(s.sql, s.changeRequestId);

    expect(findings).toMatchObject([
      { title: "finding", category: "other" },
      { title: "finding", category: "other" },
    ]);
    expect(() =>
      runSnapshotSchema.shape.openFindings.parse(findings),
    ).not.toThrow();
  });
});

describe("the Findings a Review settles", () => {
  it("are those in its files, and those whose file left the merge request", async () => {
    const s = await setup();
    const touched = await s.finding("touched.ts");
    await s.finding("reviewed-earlier.ts");
    const reverted = await s.finding("reverted.ts");
    const gone = await s.finding("gone.ts");
    await s.finding("left-out-by-gitlab.ts");
    const target = forgeWith({
      head: { "reverted.ts": "same", "left-out-by-gitlab.ts": "new" },
      base: { "reverted.ts": "same", "left-out-by-gitlab.ts": "old" },
    });
    const settle = async (addsFile: boolean) => {
      const result = await findingsToJudge(s.sql, target, s.changeRequestId, {
        refs,
        diffs: [diff("touched.ts"), diff("reviewed-earlier.ts")],
        touchedPaths: ["touched.ts"],
        addsFile,
      });
      if (!result.ok) throw new Error(result.error);
      return {
        ask: result.value.ask.map((f) => f.id),
        takenBack: result.value.takenBack,
      };
    };

    expect(await settle(false)).toEqual({
      ask: [touched],
      takenBack: [reverted, gone],
    });
    // The file may have been renamed, so only the engine can tell.
    expect(await settle(true)).toEqual({
      ask: [touched, gone],
      takenBack: [reverted],
    });
  });

  it("include once a Finding whose thread a person resolved, also after a Review of other files", async () => {
    const s = await setup();
    const resolved = await s.finding("app.ts", "dismissed");
    const other = await s.finding("other.ts", "dismissed");
    const review = async (path: string, resolutions: Resolved[] = []) => {
      const judge = await findingsToJudge(
        s.sql,
        forgeWith({ head: {}, base: {} }),
        s.changeRequestId,
        {
          refs,
          diffs: [diff(path)],
          touchedPaths: [path],
          addsFile: false,
        },
      );
      if (!judge.ok) throw new Error(judge.error);
      const id = await s.run("publishing");
      const plan = await s.sql.begin((tx) =>
        stageReview(tx, { id, changeRequestId: s.changeRequestId } as never, {
          headSha: "head",
          targetBranch: "main",
          diffs: [],
          judge: judge.value,
          policy: undefined,
          findings: [],
          select: (findings) => findings,
          resolutions,
          walkthrough: undefined,
          guide: undefined,
          effortLabels: false,
          learnings: {
            applied: [],
            proposals: [resolved, other].map((findingId) => ({
              findingId,
              text: "Rule.",
            })),
            offered: [],
          },
        }),
      );
      await s.sql`
        update run set state = 'completed', plan = ${s.sql.json(plan as never)}
        where id = ${id}`;
      return { ask: judge.value.ask, plan };
    };

    expect((await review("unrelated.ts")).ask).toEqual([]);
    const { ask, plan } = await review("app.ts", [
      { findingId: resolved, status: "fixed" },
      { findingId: other, status: "fixed" },
    ]);

    expect(ask).toMatchObject([{ id: resolved, threadResolved: true }]);
    expect(plan.resolve.map((r) => r.findingId)).toEqual([resolved]);
    expect(plan.unjudged).toEqual([]);
    expect(plan.learnings?.proposals.map((p) => p.findingId)).toEqual([other]);
    expect((await review("app.ts")).ask).toEqual([]);
  });
});
