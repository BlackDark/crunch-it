import { describe, expect, it } from "vitest";
import { findingHeadline } from "./finding-style.ts";

const finding = {
  severity: "critical",
  title: "SQL injection",
  category: "Security",
} as const;

describe("findingHeadline", () => {
  it("puts the severity icon and the bold title first, then severity and category", () => {
    expect(findingHeadline(finding, false)).toBe(
      "🔴 **SQL injection** · critical · security",
    );
  });

  it("puts the rocket in front once the Finding is fixed", () => {
    expect(findingHeadline(finding, true)).toBe(
      "🚀 🔴 **SQL injection** · critical · security",
    );
  });

  it("shows Markdown characters in a title as written", () => {
    expect(
      findingHeadline({ ...finding, title: "Glob a*b*c matches `_x_`" }, false),
    ).toBe("🔴 **Glob a\\*b\\*c matches \\`\\_x\\_\\`** · critical · security");
  });

  it("keeps a title the model wrapped over lines on one line", () => {
    expect(
      findingHeadline({ ...finding, title: "Off-by-one\n in  paging" }, false),
    ).toBe("🔴 **Off-by-one in paging** · critical · security");
  });
});
