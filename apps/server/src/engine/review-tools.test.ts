import { describe, expect, it } from "vitest";
import { sampleOpenFindings, sampleSnapshot } from "../test-support/run-dir.ts";
import {
  createAnchorValidator,
  diffManifest,
  renderDiff,
  snapshotTools,
  submittedFinding,
} from "./review-tools.ts";

describe("renderDiff", () => {
  it("numbers hunk lines and supports batch paths filtering", () => {
    const snapshot = {
      ...sampleSnapshot,
      diff: [
        ...sampleSnapshot.diff,
        {
          oldPath: "assets/logo.png",
          newPath: "assets/logo.png",
          patch: "",
        },
        {
          oldPath: "src/b.ts",
          newPath: "src/b.ts",
          patch: "@@ -1,1 +1,2 @@\n export const x = 1;\n+export const y = 2;",
        },
      ],
    };

    const all = renderDiff(snapshot);
    expect(all).toContain("  2 | +  for (let i = 0; i <= n; i++) {}");
    expect(all).toContain("+++ b/assets/logo.png\n(no text diff)");

    const subset = renderDiff(snapshot, {
      paths: ["src/b.ts", "assets/logo.png"],
    });
    expect(subset).not.toContain("src/app.ts");
    expect(subset).toContain("1 1 |  export const x = 1;");
    expect(subset).toContain("  2 | +export const y = 2;");
    expect(subset).toContain("assets/logo.png");
  });

  it("serves explicit paths from the full snapshot in cohort snapshotTools", async () => {
    const full = {
      ...sampleSnapshot,
      diff: [
        ...sampleSnapshot.diff,
        {
          oldPath: "src/other.ts",
          newPath: "src/other.ts",
          patch: "@@ -1,1 +1,2 @@\n export const a = 1;\n+export const b = 2;",
        },
      ],
    };
    const firstDiff = full.diff[0];
    if (!firstDiff) throw new Error("expected first diff");
    const cohort = { ...full, diff: [firstDiff] };
    const getDiff = snapshotTools(cohort, full).find(
      (t) => t.name === "get_diff",
    );
    if (!getDiff) throw new Error("expected get_diff tool");
    const defaultText = await getDiff.execute(
      "1",
      {},
      undefined,
      undefined,
      undefined as never,
    );
    expect(defaultText.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("src/app.ts"),
    });
    expect((defaultText.content[0] as { text: string }).text).not.toContain(
      "src/other.ts",
    );

    const explicitText = await getDiff.execute(
      "2",
      { path: "src/other.ts" },
      undefined,
      undefined,
      undefined as never,
    );
    expect(explicitText.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("export const b = 2;"),
    });
  });
});

describe("diffManifest", () => {
  it("lists line counts, binary files, open Findings, and incremental omissions", () => {
    const snapshot = {
      ...sampleSnapshot,
      diff: [
        ...sampleSnapshot.diff,
        { oldPath: "img.png", newPath: "img.png", patch: "" },
      ],
      changedFiles: [
        ...sampleSnapshot.changedFiles,
        { path: "img.png", added: 0, removed: 0 },
        { path: "src/earlier.ts", added: 5, removed: 1 },
      ],
      openFindings: sampleOpenFindings,
    };
    const manifest = diffManifest(snapshot);
    expect(manifest).toContain("Files in this Review's diff");
    expect(manifest).toContain("`src/app.ts` (+2/-1) [1 open]");
    expect(manifest).toContain("`img.png` (no text diff)");
    expect(manifest).toContain(
      "1 other file of this change is not in this diff (reviewed earlier or omitted due to size limits).",
    );
  });
});

describe("createAnchorValidator", () => {
  it("reports valid hunk ranges, rename paths, and missing files", () => {
    const snapshot = {
      ...sampleSnapshot,
      diff: [
        ...sampleSnapshot.diff,
        {
          oldPath: "src/old.ts",
          newPath: "src/renamed.ts",
          patch: "@@ -1,1 +1,1 @@\n-old();\n+newFn();",
        },
      ],
    };
    const validate = createAnchorValidator(snapshot);

    expect(
      validate({ path: "src/app.ts", side: "new", startLine: 2, endLine: 3 }),
    ).toBeUndefined();
    expect(
      validate({ path: "src/app.ts", side: "new", startLine: 2, endLine: 99 }),
    ).toContain("Valid ranges: new: 1-3; old: 1-2.");
    expect(
      validate({ path: "src/old.ts", side: "new", startLine: 1, endLine: 1 }),
    ).toContain('use "src/renamed.ts" for side "new"');
    expect(
      validate({
        path: "src/missing.ts",
        side: "new",
        startLine: 1,
        endLine: 1,
      }),
    ).toContain("Available paths: src/app.ts, src/renamed.ts");
  });
});

describe("submittedFinding", () => {
  const base = {
    severity: "high" as const,
    title: "Off by one",
    category: "bug",
    path: "src/app.ts",
    startLine: 2,
    endLine: 2,
    side: "new" as const,
    message: "Loop runs one extra time.",
  };

  it("rejects suggestions that include copied diff line-number prefixes without rejecting valid code", () => {
    const schema = submittedFinding(10);
    for (const invalid of [
      "  2 | +  for (let i = 0; i < n; i++) {}",
      "const x = 1;\n  2 | +const y = 2;",
      "  2 | -  oldLine();",
      "10 12 |  unchangedContext();",
    ]) {
      expect(schema.safeParse({ ...base, suggestion: invalid }).success).toBe(
        false,
      );
    }
    for (const valid of [
      "  for (let i = 0; i < n; i++) {}",
      "2024 - roadmap item",
      "001-initial schema",
      "42 + answer",
      "const flags = (\n  42 | mask\n);",
    ]) {
      expect(schema.safeParse({ ...base, suggestion: valid }).success).toBe(
        true,
      );
    }
  });
});
