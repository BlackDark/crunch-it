import { describe, expect, it } from "vitest";
import {
  type EffectiveSetting,
  effectiveSettings,
  type SourcedLayer,
} from "./effective-config.ts";
import { defaultIgnoreGlobs, resolveReviewConfig } from "./review-config.ts";

const host: Parameters<typeof effectiveSettings>[1] = {
  approvalAllowed: false,
  webAllowed: false,
  learningsAllowed: true,
  allowedContextRefs: [],
  commandOverrides: ["review.minSeverity"],
};

const platform = { kind: "group", path: "platform" } as const;
const backend = { kind: "group", path: "platform/backend" } as const;

const layers: SourcedLayer[] = [
  { source: { kind: "host" }, layer: { language: "German" } },
  {
    source: platform,
    layer: {
      instructions: "Platform rules.",
      review: { minSeverity: "low", ignoreGlobs: ["*.snap"] },
      learnings: { enabled: false },
    },
  },
  {
    source: backend,
    layer: {
      instructions: "Backend rules.",
      review: { minSeverity: "medium" },
    },
  },
  {
    source: { kind: "project" },
    layer: {
      review: { maxFindings: 5 },
      approval: { enabled: true },
      learnings: { enabled: true },
      context: { ref: "head" },
    },
  },
];

const byKey = (settings: EffectiveSetting[]) =>
  Object.fromEntries(settings.map((s) => [s.key, s]));

describe("effectiveSettings", () => {
  const settings = byKey(effectiveSettings(layers, host));

  it("names the layer each replaced value comes from, the nearest group for a scalar", () => {
    expect(settings["review.requestChangesAt"]).toMatchObject({
      value: "high",
      source: { kind: "default" },
    });
    expect(settings.language).toMatchObject({
      value: "German",
      source: { kind: "host" },
    });
    expect(settings["review.minSeverity"]).toMatchObject({
      value: "medium",
      source: backend,
      overridable: true,
    });
    expect(settings["review.maxFindings"]).toMatchObject({
      value: 5,
      source: { kind: "project" },
      overridable: false,
    });
  });

  it("shows each layer's part of an appended key, across two groups and the defaults", () => {
    expect(settings.instructions?.parts).toEqual([
      { source: platform, value: "Platform rules." },
      { source: backend, value: "Backend rules." },
    ]);
    expect(settings["review.ignoreGlobs"]).toMatchObject({
      value: [...defaultIgnoreGlobs, "*.snap"],
      parts: [
        { source: { kind: "default" }, value: defaultIgnoreGlobs },
        { source: platform, value: ["*.snap"] },
      ],
    });
  });

  it("names the layer that turned Learnings off, even when a layer above sets them on", () => {
    expect(settings["learnings.enabled"]).toMatchObject({
      value: false,
      merge: "all",
      source: platform,
    });
  });

  it("says which host key keeps a value from taking effect", () => {
    expect(settings["approval.enabled"]).toMatchObject({
      value: true,
      limitedBy: "approvalAllowed",
    });
    expect(settings["context.ref"]).toMatchObject({
      value: "head",
      limitedBy: "allowedContextRefs",
    });
    expect(settings["web.enabled"]?.limitedBy).toBeUndefined();
  });

  it("lists every layer key with a description, and values equal to what a Run resolves", () => {
    const all = effectiveSettings([], host);
    expect(all.map((s) => s.key)).toContain(
      "statusComment.reviewerGuide.focusFiles",
    );
    expect(all.filter((s) => s.description === "")).toEqual([]);
    const { config } = resolveReviewConfig(layers.map((l) => l.layer));
    expect(settings["review.ignoreGlobs"]?.value).toEqual(
      config.review.ignoreGlobs,
    );
    expect(settings["autoReview.ignoreLabels"]?.value).toEqual(
      config.autoReview.ignoreLabels,
    );
  });
});
