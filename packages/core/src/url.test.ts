import { describe, expect, it } from "vitest";
import { findForge, sameForge, trimSlashes } from "./url.ts";

describe("Forge URLs", () => {
  it("strips every trailing slash and nothing else", () => {
    expect(trimSlashes("https://gitlab.example//")).toBe(
      "https://gitlab.example",
    );
    expect(trimSlashes("https://gitlab.example/sub")).toBe(
      "https://gitlab.example/sub",
    );
    expect(trimSlashes("///")).toBe("");
  });

  it("finds a Forge whatever the trailing slashes on either side", () => {
    const forges = [
      { baseUrl: "https://a.example/" },
      { baseUrl: "https://b.example" },
    ];
    expect(findForge(forges, "https://b.example//")).toBe(forges[1]);
    expect(findForge(forges, "https://a.example")).toBe(forges[0]);
    expect(findForge(forges, "https://a.example/sub")).toBeUndefined();
    expect(sameForge("https://a.example", "https://a.example/")).toBe(true);
  });
});
