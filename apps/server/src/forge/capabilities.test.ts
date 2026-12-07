import { describe, expect, it } from "vitest";
import { gitlabCapabilities } from "./capabilities.ts";

describe("gitlabCapabilities", () => {
  it("reads CE 19.6.2 as free with positionless drafts", () => {
    expect(
      gitlabCapabilities("19.6.2", { enterprise: false, plan: "free" }),
    ).toEqual({ tier: "free", positionlessDrafts: true, requestChanges: true });
  });

  it("reads a Premium instance from its metadata", () => {
    expect(
      gitlabCapabilities("18.6.0-ee", { enterprise: true, plan: "premium" }),
    ).toEqual({
      tier: "premium",
      positionlessDrafts: true,
      requestChanges: false,
    });
    expect(
      gitlabCapabilities("19.1.0-ee", { enterprise: true, plan: "premium" }),
    ).toMatchObject({ tier: "premium", requestChanges: true });
  });

  it("posts positionless Findings as discussions below 18.6", () => {
    expect(gitlabCapabilities("18.5.3", {})).toMatchObject({
      positionlessDrafts: false,
    });
  });

  it("requests changes only from 19.1, where bulk_publish takes reviewer_state", () => {
    expect(gitlabCapabilities("19.0.4", { plan: "free" })).toMatchObject({
      requestChanges: false,
    });
  });

  it("degrades to unknown when version or tier are missing", () => {
    const unknown = {
      tier: "unknown",
      positionlessDrafts: false,
      requestChanges: false,
    };
    expect(gitlabCapabilities(null, null)).toEqual(unknown);
    expect(gitlabCapabilities("garbage", { plan: null })).toEqual(unknown);
  });
});
