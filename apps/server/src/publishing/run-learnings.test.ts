import { describe, expect, it } from "vitest";
import { addLearning } from "../learnings/learning-store.ts";
import { seedRuns } from "../test-support/run-seed.ts";
import type { ForgeContext } from "./forge-context.ts";
import {
  learningTarget,
  leftOutNotice,
  loadRunLearnings,
  markOffered,
  publishLearnings,
  withLearningsHash,
} from "./run-learnings.ts";

const caps = { maxActive: 1, maxActiveBytes: 8192, maxPending: 20 };

async function setup() {
  const { sql } = await seedRuns([
    {
      path: "group/app",
      findings: ["dismissed", "dismissed", "dismissed", "dismissed", "open"],
    },
  ]);
  const [project] = await sql<{ id: string; path: string }[]>`
    select id, path from project`;
  const target = await learningTarget(sql, {
    projectRowId: Number(project?.id),
    projectPath: project?.path ?? "",
  });
  const findings = (
    await sql<{ id: string; changeRequestId: string }[]>`
      select id, change_request_id as "changeRequestId" from finding order by id`
  ).map((f) => ({
    id: Number(f.id),
    changeRequestId: Number(f.changeRequestId),
  }));
  const changeRequestId = findings[0]?.changeRequestId ?? 0;
  return { sql, target, findings, changeRequestId };
}

const roles = new Map([
  [1, 30],
  [2, 20],
]);
const roleOf = async (userId: number) => ({
  ok: true as const,
  value: roles.get(userId) ?? 0,
});

describe("Learnings of a Run", () => {
  it("offers dismissed Findings once, only those a Developer dismissed and without a Learning", async () => {
    const { sql, target, findings, changeRequestId } = await setup();
    const [byDeveloper, byReporter, , proposed] = findings.map((f) => f.id) as [
      number,
      number,
      number,
      number,
    ];
    await sql`update finding set dismissed_by = 1 where id in (${byDeveloper}, ${proposed})`;
    await sql`update finding set dismissed_by = 2 where id = ${byReporter}`;
    await addLearning(
      sql,
      target,
      {
        text: "Proposed already.",
        active: false,
        source: "finding",
        author: "bot",
        sourceFindingId: proposed,
      },
      caps,
    );
    const load = (offerDismissed: boolean) =>
      loadRunLearnings(sql, {
        target,
        caps,
        changeRequestId,
        offerDismissed,
        roleOf,
      });

    const first = await load(true);
    expect(first.ok && first.value.dismissedFindings.map((f) => f.id)).toEqual([
      String(byDeveloper),
    ]);
    const forked = await load(false);
    expect(forked.ok && forked.value.dismissedFindings).toEqual([]);

    await sql.begin((tx) =>
      markOffered(tx, changeRequestId, [String(byDeveloper)]),
    );
    const again = await load(true);
    expect(again.ok && again.value.dismissedFindings).toEqual([]);
  });

  it("takes the active Learnings within the cap and folds them into the config hash", async () => {
    const { sql, target, changeRequestId } = await setup();
    for (const text of ["One.", "Two."])
      await addLearning(
        sql,
        target,
        { text, active: true, source: "cli", author: "ops" },
        { ...caps, maxActive: 5 },
      );

    const loaded = await loadRunLearnings(sql, {
      target,
      caps,
      changeRequestId,
      offerDismissed: false,
      roleOf,
    });

    expect(loaded.ok && loaded.value).toMatchObject({
      learnings: [{ text: "One." }],
      leftOut: 1,
    });
    expect(leftOutNotice(1)).toContain("1 active Learning was left out");
    expect(withLearningsHash("abc", [])).toBe("abc");
    const one = withLearningsHash("abc", [{ id: 1, text: "One." }]);
    expect(one).not.toBe("abc");
    expect(withLearningsHash("abc", [{ id: 1, text: "Changed." }])).not.toBe(
      one,
    );
  });
});

describe("publishing a Run's Learnings", () => {
  it("replies once per pending proposal and skips one whose Learning a reset disabled", async () => {
    const { sql, target, findings, changeRequestId } = await setup();
    const [first, second] = findings.map((f) => String(f.id));
    await sql`update finding set discussion_id = 'd-' || id::text`;
    await addLearning(
      sql,
      target,
      {
        text: "Reset before publishing.",
        active: false,
        source: "finding",
        author: "bot",
        sourceFindingId: Number(second),
      },
      caps,
    );
    await sql`update learning set state = 'disabled'`;
    const posted: { discussionId: string; body: string }[] = [];
    const context = {
      projectRowId: target.projectId,
      projectPath: target.projectPath,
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

    const notices = await publishLearnings(
      sql,
      context,
      { id: 1, changeRequestId },
      {
        applied: [],
        proposals: [
          { findingId: first ?? "", text: "A new rule." },
          { findingId: second ?? "", text: "Ignored." },
        ],
      },
      { caps, verify: async () => true },
    );

    expect(notices).toEqual({ ok: true, value: [] });
    expect(posted).toEqual([
      {
        discussionId: `d-${first}`,
        body: expect.stringContaining("Proposed Learning #"),
      },
    ]);
  });
});
