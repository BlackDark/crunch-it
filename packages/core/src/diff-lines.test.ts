import { describe, expect, it } from "vitest";
import {
  diffLineIndex,
  formatLineRanges,
  numberDiffPatch,
} from "./diff-lines.ts";

const samplePatch = [
  "@@ -10,4 +10,5 @@ function f() {",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const c = 4;",
  " return a + b;",
  "\\ No newline at end of file",
].join("\n");

describe("diffLineIndex", () => {
  it("indexes old and new lines across hunks and ignores no-newline markers", () => {
    const index = diffLineIndex(samplePatch);
    expect([...index.byOld.keys()]).toEqual([10, 11, 12]);
    expect([...index.byNew.keys()]).toEqual([10, 11, 12, 13]);
    expect(index.byOld.get(10)).toEqual({ old: 10, new: 10 });
    expect(index.byOld.get(11)).toEqual({ old: 11 });
    expect(index.byNew.get(11)).toEqual({ new: 11 });
    expect(index.byNew.get(13)).toEqual({ old: 12, new: 13 });
  });

  it("handles empty patches", () => {
    const index = diffLineIndex("");
    expect(index.byOld.size).toBe(0);
    expect(index.byNew.size).toBe(0);
  });
});

describe("formatLineRanges", () => {
  it("groups contiguous lines and separates disjoint hunks", () => {
    expect(formatLineRanges([42, 1, 2, 3, 10, 40, 41])).toBe("1-3, 10, 40-42");
    expect(formatLineRanges([])).toBe("none");
  });
});

describe("numberDiffPatch", () => {
  it("prefixes hunk lines with aligned old and new line numbers", () => {
    expect(numberDiffPatch(samplePatch)).toBe(
      [
        "@@ -10,4 +10,5 @@ function f() {",
        "10 10 |  const a = 1;",
        "11    | -const b = 2;",
        "   11 | +const b = 3;",
        "   12 | +const c = 4;",
        "12 13 |  return a + b;",
        "\\ No newline at end of file",
      ].join("\n"),
    );
  });

  it("returns empty string for empty binary patches", () => {
    expect(numberDiffPatch("")).toBe("");
  });
});
