import { describe, expect, it } from "vitest";
import { sampleSnapshot } from "../test-support/run-dir.ts";
import { dedupeFindings, moduleKey, partitionSnapshot } from "./cohort.ts";

describe("moduleKey", () => {
  it("strips test directory segments so source and tests share a cohort", () => {
    expect(moduleKey("src/auth/login.ts")).toBe("src/auth");
    expect(moduleKey("src/auth/__tests__/login.test.ts")).toBe("src/auth");
    expect(moduleKey("tests/auth/login.test.ts")).toBe("auth");
    expect(moduleKey("README.md")).toBe(".");
  });
});

describe("partitionSnapshot", () => {
  it("keeps small diffs in a single cohort and splits large diffs capped at maxCohorts", () => {
    expect(partitionSnapshot(sampleSnapshot)).toHaveLength(1);

    const diff = Array.from({ length: 20 }, (_, i) => ({
      oldPath: `pkg${i % 4}/file${i}.ts`,
      newPath: `pkg${i % 4}/file${i}.ts`,
      patch: "@@ -1,1 +1,2 @@\n export const a = 1;\n+export const b = 2;",
    }));
    const sampleOpen = sampleSnapshot.openFindings[0];
    expect(sampleOpen).toBeDefined();
    if (!sampleOpen) return;
    const big = {
      ...sampleSnapshot,
      diff,
      openFindings: [
        { ...sampleOpen, path: "pkg0/file0.ts" },
        {
          ...sampleOpen,
          id: "f-9",
          path: "pkg3/file3.ts",
        },
      ],
      config: {
        ...sampleSnapshot.config,
        pathInstructions: [
          { path: "pkg0/**", instructions: "Pkg0 rule." },
          { path: "pkg3/**", instructions: "Pkg3 rule." },
        ],
      },
    };
    const cohorts = partitionSnapshot(big, {
      triggerFiles: 5,
      triggerLines: 100,
      maxFiles: 4,
      maxLines: 100,
      maxCohorts: 3,
    });
    expect(cohorts).toHaveLength(3);
    expect(cohorts.flatMap((c) => c.diff)).toHaveLength(20);
    expect(cohorts[0]?.config.pathInstructions).toEqual([
      { path: "pkg0/**", instructions: "Pkg0 rule." },
    ]);
    expect(cohorts[0]?.openFindings.map((f) => f.path)).toEqual([
      "pkg0/file0.ts",
    ]);
  });
});

describe("dedupeFindings", () => {
  const base = {
    title: "Bug",
    category: "bug",
    path: "src/app.ts",
    startLine: 2,
    endLine: 4,
    side: "new" as const,
    message: "Problem.",
  };

  it("merges overlapping same-category findings keeping highest severity", () => {
    const result = dedupeFindings([
      { ...base, severity: "medium" },
      { ...base, severity: "high", startLine: 3, endLine: 5 },
      { ...base, severity: "low", category: "security" },
      { ...base, severity: "low", startLine: 10, endLine: 10 },
    ]);
    expect(result).toHaveLength(3);
    expect(result[0]?.severity).toBe("high");
    expect(result[1]?.category).toBe("security");
    expect(result[2]?.startLine).toBe(10);
  });
});
