import { describe, expect, it } from "vitest";
import { findingBadges } from "./finding-style.ts";

describe("findingBadges", () => {
  it("shows the severity and a known category with their icons", () => {
    expect(findingBadges("critical", "security")).toBe(
      "🔴 Critical · 🔒 security",
    );
    expect(findingBadges("nit", "Style")).toBe("⚪ Nit · 🎨 style");
  });

  it("gives a category the model made up a generic tag", () => {
    expect(findingBadges("medium", "naming")).toBe("🟡 Medium · 🏷️ naming");
  });
});
