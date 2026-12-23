import { describe, expect, it } from "vitest";
import { sampleOpenFindings, sampleSnapshot } from "../test-support/run-dir.ts";
import { dedupeFindings, moduleKey, partitionSnapshot } from "./cohort.ts";

describe("moduleKey", () => {
  it("strips src and test directory segments so source and tests share a cohort", () => {
    expect(moduleKey("src/auth/login.ts")).toBe("auth");
    expect(moduleKey("src/auth/__tests__/login.test.ts")).toBe("auth");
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
    const sampleOpen = sampleOpenFindings[0];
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
        {
          ...sampleOpen,
          id: "f-orphan",
          path: "elsewhere/unmatched.ts",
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
    expect(Math.max(...cohorts.map((c) => c.diff.length))).toBeLessThanOrEqual(
      10,
    );
    const pkg0Cohort = cohorts.find((c) =>
      c.diff.some((d) => d.newPath === "pkg0/file0.ts"),
    );
    expect(pkg0Cohort?.config.pathInstructions).toContainEqual({
      path: "pkg0/**",
      instructions: "Pkg0 rule.",
    });
    expect(pkg0Cohort?.openFindings.map((f) => f.path)).toContain(
      "pkg0/file0.ts",
    );
    expect(cohorts.at(-1)?.openFindings.map((f) => f.id)).toContain("f-orphan");

    // Skewed diff counterexample: 6 x 1,000-line files + 60 tiny files must stay balanced, never [1,1,1,1,1,61].
    const hugePatch = `@@ -1,1 +1,1000 @@\n${"+const x = 1;\n".repeat(1000)}`;
    const skewed = [
      ...Array.from({ length: 6 }, (_, i) => ({
        oldPath: `a/big${i}.ts`,
        newPath: `a/big${i}.ts`,
        patch: hugePatch,
      })),
      ...Array.from({ length: 60 }, (_, i) => ({
        oldPath: `z/small${i}.ts`,
        newPath: `z/small${i}.ts`,
        patch: "@@ -1,1 +1,2 @@\n const a = 1;\n+const b = 2;",
      })),
    ];
    const balanced = partitionSnapshot({
      ...sampleSnapshot,
      diff: skewed,
      openFindings: [],
    });
    expect(balanced).toHaveLength(6);
    expect(Math.max(...balanced.map((c) => c.diff.length))).toBeLessThanOrEqual(
      14,
    );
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

  it("merges exact-range same-title duplicates but keeps distinct titles or overlapping ranges", () => {
    const result = dedupeFindings([
      { ...base, severity: "medium" },
      { ...base, severity: "high" },
      { ...base, severity: "low", title: "Different bug on same lines" },
      { ...base, severity: "low", startLine: 3, endLine: 5, title: "Distinct" },
      { ...base, severity: "low", category: "security" },
    ]);
    expect(result).toHaveLength(4);
    expect(result[0]?.severity).toBe("high");
    expect(result[1]?.title).toBe("Different bug on same lines");
    expect(result[2]?.title).toBe("Distinct");
    expect(result[3]?.category).toBe("security");
  });
});
