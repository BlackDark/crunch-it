import { describe, expect, it } from "vitest";
import { sampleSnapshot } from "../test-support/run-dir.ts";
import { diffManifest, renderDiff } from "./review-tools.ts";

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
    };
    const manifest = diffManifest(snapshot);
    expect(manifest).toContain("Files in this Review's diff");
    expect(manifest).toContain("`src/app.ts` (+2/-1) [1 open]");
    expect(manifest).toContain("`img.png` (no text diff)");
    expect(manifest).toContain(
      "This is an incremental Review; 1 other file of the change was reviewed before and is not in this diff.",
    );
  });
});
