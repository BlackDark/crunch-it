import { describe, expect, it } from "vitest";
import { sampleSnapshot } from "../test-support/run-dir.ts";
import { matchedChecklists } from "./checklists.ts";

describe("matchedChecklists", () => {
  it("triggers by file glob and diff content and respects disabledChecklists", () => {
    const sqlSnapshot = {
      ...sampleSnapshot,
      diff: [
        {
          oldPath: null,
          newPath: "apps/server/drizzle/0024_add_idx.sql",
          patch: "@@ -0,0 +1,1 @@\n+ALTER TABLE users ADD COLUMN role text;",
        },
      ],
    };
    const names = matchedChecklists(sqlSnapshot).map((c) => c.name);
    expect(names).toContain("database-migrations");
    expect(names).toContain("security");
    expect(names).not.toContain("ci-and-docker");

    const disabled = matchedChecklists({
      ...sqlSnapshot,
      config: { ...sqlSnapshot.config, disabledChecklists: ["security"] },
    }).map((c) => c.name);
    expect(disabled).toContain("database-migrations");
    expect(disabled).not.toContain("security");
  });

  it("stays silent on unrelated simple code changes", () => {
    expect(matchedChecklists(sampleSnapshot)).toEqual([]);
  });
});
