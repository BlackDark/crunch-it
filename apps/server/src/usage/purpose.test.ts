import { describe, expect, it } from "vitest";
import { runCost } from "../publishing/run-cost.ts";
import { seedRuns } from "../test-support/run-seed.ts";
import { purposeOf } from "./purpose.ts";

const table = [
  { role: "review", kind: "review", purpose: "review" },
  { role: "review", kind: "reply", purpose: "review" },
  { role: "summary", kind: "review", purpose: "walkthrough" },
  { role: "summary", kind: "full_review", purpose: "walkthrough" },
  { role: "summary", kind: "reply", purpose: "reply" },
  { role: "fallback", kind: "reply", purpose: "reply" },
  { role: "fallback", kind: "review", purpose: "unknown" },
  { role: "fallback", kind: "full_review", purpose: "unknown" },
] as const;

describe("the Purpose of a model call", () => {
  it.each(table)(
    "$role in a $kind Run is $purpose",
    ({ role, kind, purpose }) => {
      expect(purposeOf(role, kind)).toBe(purpose);
    },
  );

  it("is the same in SQL, and old fallback rows count as on the fallback model", async () => {
    const { sql } = await seedRuns(
      table.map(({ role, kind }) => ({
        path: "g/p",
        kind,
        calls: [{ role, input: 1, output: 1, cost: 0 }],
      })),
    );
    const runs = await sql<{ id: string; changeRequestId: string }[]>`
      select id, change_request_id as "changeRequestId" from run order by id`;

    const lines = [];
    for (const run of runs) {
      const cost = await runCost(sql, {
        id: Number(run.id),
        changeRequestId: Number(run.changeRequestId),
      });
      lines.push(
        ...cost.calls.map(({ purpose, fallback }) => ({ purpose, fallback })),
      );
    }

    expect(lines).toEqual(
      table.map(({ role, purpose }) => ({
        purpose,
        fallback: role === "fallback",
      })),
    );
  });

  it("keeps the role of a call on the fallback model", async () => {
    const { sql } = await seedRuns([
      {
        path: "g/p",
        calls: [
          { role: "review", fallback: true, input: 1, output: 1, cost: 0 },
          { role: "summary", fallback: true, input: 1, output: 1, cost: 0 },
        ],
      },
    ]);
    const [run] = await sql<{ id: string; changeRequestId: string }[]>`
      select id, change_request_id as "changeRequestId" from run`;

    const cost = await runCost(sql, {
      id: Number(run?.id),
      changeRequestId: Number(run?.changeRequestId),
    });

    expect(
      cost.calls.map(({ purpose, fallback }) => ({ purpose, fallback })),
    ).toEqual([
      { purpose: "review", fallback: true },
      { purpose: "walkthrough", fallback: true },
    ]);
  });
});
