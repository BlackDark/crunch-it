import { describe, expect, it } from "vitest";
import { gitlabCapabilities } from "./capabilities.ts";

describe("gitlabCapabilities", () => {
  it("reads CE 19.6.2 as free with positionless drafts", () => {
    expect(
      gitlabCapabilities("19.6.2", { enterprise: false, plan: "free" }),
    ).toEqual({ tier: "free", positionlessDrafts: true });
  });

  it("reads a Premium instance from its metadata", () => {
    expect(
      gitlabCapabilities("18.6.0-ee", { enterprise: true, plan: "premium" }),
    ).toEqual({ tier: "premium", positionlessDrafts: true });
  });

  it("posts positionless Findings as discussions below 18.6", () => {
    expect(gitlabCapabilities("18.5.3", {})).toMatchObject({
      positionlessDrafts: false,
    });
  });

  it("degrades to unknown when version or tier are missing", () => {
    expect(gitlabCapabilities(null, null)).toEqual({
      tier: "unknown",
      positionlessDrafts: false,
    });
    expect(gitlabCapabilities("garbage", { plan: null })).toEqual({
      tier: "unknown",
      positionlessDrafts: false,
    });
  });
});
