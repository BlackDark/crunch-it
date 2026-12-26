import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  approvalEnabled,
  commandOverrideLayer,
  configJsonSchema,
  enabledGuideRows,
  type Finding,
  hostConfigSchema,
  hostLayer,
  isIgnoredPath,
  learningsEnabled,
  matchingPathInstructions,
  overridableKeys,
  readConfigLayer,
  resolveReviewConfig,
  selectFindings,
  skipsAutomaticRun,
} from "./index.ts";

const host = (input: object) =>
  hostLayer(
    hostConfigSchema.parse({
      command: "runner",
      runnerSocket: "/ipc/runner.sock",
      ...input,
    }),
  );

describe("resolveReviewConfig", () => {
  it("uses the built-in defaults without layers", () => {
    const { config } = resolveReviewConfig([]);
    expect(config).toMatchObject({
      language: "English",
      instructions: "",
      review: {
        minSeverity: "nit",
        maxFindings: 20,
        suggestionMaxLines: 10,
        pathInstructions: [],
        verify: false,
        checklists: { disable: [] },
      },
      autoReview: { ignoreAuthors: [], ignoreLabels: ["no-review"] },
      context: { ref: "target" },
      approval: { enabled: false },
    });
    expect(config.review.requestChangesAt).toBe("high");
    expect(config.review.ignoreGlobs).toEqual(
      expect.arrayContaining([
        "pnpm-lock.yaml",
        "package-lock.json",
        "yarn.lock",
        "*.min.js",
        "*.map",
      ]),
    );
  });

  it("lets a higher layer override scalars and append instructions and lists", () => {
    const group = readConfigLayer(
      "group settings",
      "language: German\ninstructions: Be brief.\nautoReview:\n  ignoreAuthors: [renovate-bot]\n",
    );
    const project = readConfigLayer(
      "project file",
      [
        "instructions: Mention tests.",
        "review:",
        "  minSeverity: medium",
        "  maxFindings: 5",
        "  ignoreGlobs: ['docs/**']",
        "  pathInstructions:",
        "    - { path: 'src/**', instructions: Check error handling. }",
        "autoReview:",
        "  ignoreLabels: [wip]",
      ].join("\n"),
    );
    const { config } = resolveReviewConfig([
      host({ instructions: "Host rules." }),
      ...[group, project].map((read) => read.layer ?? {}),
    ]);
    expect(config.language).toBe("German");
    expect(config.instructions).toBe(
      "Host rules.\n\nBe brief.\n\nMention tests.",
    );
    expect(config.review).toMatchObject({
      minSeverity: "medium",
      maxFindings: 5,
    });
    expect(config.review.ignoreGlobs).toEqual(
      expect.arrayContaining(["pnpm-lock.yaml", "docs/**"]),
    );
    expect(config.review.pathInstructions).toEqual([
      { path: "src/**", instructions: "Check error handling." },
    ]);
    expect(config.autoReview).toEqual({
      ignoreAuthors: ["renovate-bot"],
      ignoreLabels: ["no-review", "wip"],
    });
  });

  it("shows every Reviewer Guide row and no effort label by default, and a layer turns single rows off or on", () => {
    expect(enabledGuideRows(resolveReviewConfig([]).config)).toEqual([
      "effort",
      "risk",
      "focusFiles",
      "tests",
    ]);
    const group = readConfigLayer(
      "group settings",
      "statusComment:\n  reviewerGuide: { risk: false, tests: false }\n",
    );
    const project = readConfigLayer(
      "project file",
      "statusComment:\n  reviewerGuide: { tests: true }\nlabels:\n  effort: true\n",
    );
    const { config } = resolveReviewConfig(
      [group, project].map((read) => read.layer ?? {}),
    );
    expect(enabledGuideRows(config)).toEqual(["effort", "focusFiles", "tests"]);
    expect(config.labels.effort).toBe(true);
    expect(resolveReviewConfig([]).config.labels.effort).toBe(false);
  });

  it("hashes equal configs equally and different ones differently", () => {
    const a = resolveReviewConfig([{ language: "German" }]);
    const b = resolveReviewConfig([{ language: "German" }]);
    const c = resolveReviewConfig([{ language: "French" }]);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(b.hash).toBe(a.hash);
    expect(c.hash).not.toBe(a.hash);
  });
});

describe("readConfigLayer", () => {
  it("drops a host-only key with a notice and keeps the rest", () => {
    const read = readConfigLayer(
      "project file",
      "language: German\nmodels:\n  review: { baseUrl: http://x, model: m, apiKeyEnv: K }\nallowedContextRefs: [head]\n",
    );
    expect(read.layer).toEqual({ language: "German" });
    expect(read.notices).toEqual([
      expect.stringMatching(/project file.*host-only.*`models`.*ignored/),
      expect.stringMatching(/project file.*host-only.*`allowedContextRefs`/),
    ]);
  });

  it("rejects a whole invalid file with a notice naming the key", () => {
    for (const text of [
      "review:\n  maxFindings: lots\n",
      "unknownKey: 1\n",
      "context:\n  ref: --upload-pack=x\n",
    ]) {
      const read = readConfigLayer("project file", text);
      expect(read.layer).toBeUndefined();
      expect(read.notices).toEqual([
        expect.stringMatching(/project file is invalid.*so it is ignored\./s),
      ]);
    }
    expect(readConfigLayer("project file", "language: [").notices).toEqual([
      expect.stringMatching(/project file is invalid/),
    ]);
  });

  it("says what an invalid key accepts, as the settings page does", () => {
    const notice = (text: string) =>
      readConfigLayer("project file", text).notices[0];
    expect(notice("review:\n  maxFindings: 0\n")).toBe(
      "The project file is invalid (`review.maxFindings` must be a whole number from 1), so it is ignored.",
    );
    expect(notice("review:\n  minSeverity: x\n")).toContain(
      "`review.minSeverity` must be one of critical, high, medium, low, nit",
    );
    expect(notice("unknownKey: 1\n")).toContain(
      "`unknownKey` is not a setting",
    );
    for (const value of ["42", '""'])
      expect(notice(`language: ${value}\n`)).toContain(
        "`language` must be non-empty text",
      );
  });

  it("treats an empty file as an empty layer", () => {
    expect(readConfigLayer("project file", "")).toEqual({
      layer: {},
      notices: [],
    });
  });
});

describe("hostLayer", () => {
  it("rejects an invalid review key in host config", () => {
    expect(
      hostConfigSchema.safeParse({
        command: "runner",
        runnerSocket: "/ipc/runner.sock",
        review: { minSeverity: "urgent" },
      }).success,
    ).toBe(false);
  });

  it("keeps host-only keys out of the review layer", () => {
    expect(host({ language: "German", allowedContextRefs: ["head"] })).toEqual({
      language: "German",
    });
  });
});

describe("approvalEnabled", () => {
  const layered = (text: string) =>
    resolveReviewConfig([readConfigLayer("project file", text).layer ?? {}])
      .config;

  it("needs both the project's opt-in and the host's permission", () => {
    expect(approvalEnabled(layered(""), { approvalAllowed: true })).toBe(false);
    expect(
      approvalEnabled(layered("approval:\n  enabled: true\n"), {
        approvalAllowed: false,
      }),
    ).toBe(false);
    expect(
      approvalEnabled(layered("approval:\n  enabled: true\n"), {
        approvalAllowed: true,
      }),
    ).toBe(true);
  });

  it("drops budgets and the approval ceiling from a project file", () => {
    const read = readConfigLayer(
      "project file",
      "review:\n  requestChangesAt: critical\nbudgets:\n  hourlyRuns: 99\napprovalAllowed: true\n",
    );
    expect(read.layer).toEqual({ review: { requestChangesAt: "critical" } });
    expect(read.notices).toEqual([
      expect.stringMatching(/host-only.*`budgets`/),
      expect.stringMatching(/host-only.*`approvalAllowed`/),
    ]);
  });
});

describe("isIgnoredPath", () => {
  const { config } = resolveReviewConfig([
    { review: { ignoreGlobs: ["docs/**"] } },
  ]);

  it("matches globs without a slash against the file name in any directory", () => {
    expect(isIgnoredPath(config, "web/pnpm-lock.yaml")).toBe(true);
    expect(isIgnoredPath(config, "dist/app.min.js")).toBe(true);
    expect(isIgnoredPath(config, "docs/guide/intro.md")).toBe(true);
    expect(isIgnoredPath(config, "src/app.ts")).toBe(false);
    expect(isIgnoredPath(config, "src/docs/intro.md")).toBe(false);
  });

  it("matches dotfiles only with a glob that names the dot", () => {
    const { config } = resolveReviewConfig([
      { review: { ignoreGlobs: ["*.js", ".*.json", "docs/**"] } },
    ]);
    expect(isIgnoredPath(config, "src/bundle.js")).toBe(true);
    expect(isIgnoredPath(config, "src/.eslintrc.js")).toBe(false);
    expect(isIgnoredPath(config, "src/.eslintrc.json")).toBe(true);
    expect(isIgnoredPath(config, "docs/.hidden/intro.md")).toBe(false);
  });
});

describe("matchingPathInstructions", () => {
  it("filters pathInstructions with the same glob rules as ignoreGlobs", () => {
    const { config } = resolveReviewConfig([
      {
        review: {
          pathInstructions: [
            { path: "*.sql", instructions: "Check migrations." },
            { path: "src/**", instructions: "Strict TS." },
            { path: "docs/**", instructions: "Docs style." },
          ],
        },
      },
    ]);
    expect(
      matchingPathInstructions(config, ["db/001.sql", "src/app.ts"]),
    ).toEqual([
      { path: "*.sql", instructions: "Check migrations." },
      { path: "src/**", instructions: "Strict TS." },
    ]);
    expect(matchingPathInstructions(config, ["README.md"])).toEqual([]);
  });
});

describe("skipsAutomaticRun", () => {
  const { config } = resolveReviewConfig([
    { autoReview: { ignoreAuthors: ["renovate-bot"] } },
  ]);

  it("names an ignored author or label", () => {
    expect(
      skipsAutomaticRun(config, { author: "renovate-bot", labels: [] }),
    ).toBe("ignored_author");
    expect(
      skipsAutomaticRun(config, { author: "dev", labels: ["no-review"] }),
    ).toBe("ignored_label");
    expect(
      skipsAutomaticRun(config, { author: "dev", labels: ["bug"] }),
    ).toBeUndefined();
  });
});

describe("configJsonSchema", () => {
  it("matches the checked-in schema file", () => {
    const file = readFileSync(
      new URL("../crunch-it.schema.json", import.meta.url),
      "utf8",
    );
    expect(JSON.parse(file)).toEqual(configJsonSchema());
  });
});

describe("selectFindings", () => {
  const finding = (severity: Finding["severity"], path = "src/app.ts") => ({
    severity,
    title: "Finding",
    category: "correctness",
    path,
    startLine: 1,
    endLine: 1,
    side: "new" as const,
    message: `${severity} in ${path}`,
  });

  it("drops ignored paths and low severities, then keeps the highest first up to maxFindings", () => {
    const { config } = resolveReviewConfig([
      { review: { minSeverity: "medium", maxFindings: 2 } },
    ]);
    expect(
      selectFindings(config, [
        finding("medium"),
        finding("low"),
        finding("critical", "web/pnpm-lock.yaml"),
        finding("high"),
        finding("critical"),
      ]).map((f) => f.message),
    ).toEqual(["critical in src/app.ts", "high in src/app.ts"]);
  });
});

describe("commandOverrideLayer", () => {
  const allowed = ["review.minSeverity", "review.maxFindings"];

  it("turns host-allowed key=value pairs into the top config layer", () => {
    expect(
      commandOverrideLayer(allowed, {
        "review.minSeverity": "high",
        "review.maxFindings": "5",
      }),
    ).toEqual({
      ok: true,
      value: { review: { minSeverity: "high", maxFindings: 5 } },
    });
  });

  it("rejects a key the host does not allow, naming it", () => {
    expect(commandOverrideLayer(allowed, { language: "German" })).toEqual({
      ok: false,
      error: "`language` cannot be overridden by a command",
    });
  });

  it("rejects a value the config schema rejects, naming the key", () => {
    const layer = commandOverrideLayer(allowed, {
      "review.minSeverity": "urgent",
    });
    expect(layer.ok).toBe(false);
    expect(!layer.ok && layer.error).toMatch(
      /^`review\.minSeverity` must be one of /,
    );
  });

  it("defaults the overridable keys to review.minSeverity", () => {
    const parsed = hostConfigSchema.parse({
      command: "runner",
      runnerSocket: "/ipc/runner.sock",
    });
    expect(parsed.commandOverrides).toEqual(["review.minSeverity"]);
    expect(parsed.replyMinRole).toBe("developer");
  });
});

describe("learnings switch", () => {
  const allowed = { learningsAllowed: true };
  const learnings = (enabled: boolean) => ({ learnings: { enabled } });

  it("is on by default in the layers and off on the host", () => {
    const { config } = resolveReviewConfig([]);
    expect(config.learnings.enabled).toBe(true);
    const host = hostConfigSchema.parse({
      command: "runner",
      runnerSocket: "/ipc/runner.sock",
    });
    expect(host.learningsAllowed).toBe(false);
    expect(host.learningCaps).toEqual({
      maxActive: 50,
      maxActiveBytes: 8192,
      maxPending: 20,
    });
    expect(learningsEnabled(config, host)).toBe(false);
    expect(learningsEnabled(config, allowed)).toBe(true);
  });

  it("merges with AND: a group turning Learnings off wins over the Project turning them on", () => {
    const { config } = resolveReviewConfig([
      {},
      learnings(false),
      learnings(true),
    ]);
    expect(config.learnings.enabled).toBe(false);
    expect(learningsEnabled(config, allowed)).toBe(false);
  });

  it("changes the config hash", () => {
    expect(resolveReviewConfig([learnings(false)]).hash).not.toBe(
      resolveReviewConfig([]).hash,
    );
  });

  it("is refused as a command override and is not overridable by the host", () => {
    expect(
      commandOverrideLayer(["learnings.enabled"], {
        "learnings.enabled": "true",
      }),
    ).toEqual({ ok: true, value: learnings(true) });
    expect(
      hostConfigSchema.safeParse({
        command: "runner",
        runnerSocket: "/ipc/runner.sock",
        commandOverrides: ["learnings.enabled"],
      }).success,
    ).toBe(false);
    expect(
      commandOverrideLayer(overridableKeys, { "learnings.enabled": "true" }),
    ).toEqual({
      ok: false,
      error: "`learnings.enabled` cannot be overridden by a command",
    });
  });

  it("drops learningsAllowed from a project file as a host-only key", () => {
    const read = readConfigLayer(
      "project file",
      "learningsAllowed: true\nlearnings:\n  enabled: false\n",
    );
    expect(read.layer).toEqual(learnings(false));
    expect(read.notices).toEqual([
      expect.stringMatching(/host-only key `learningsAllowed`/),
    ]);
  });

  it("returns an error instead of throwing on malformed YAML or alias in command overrides", () => {
    for (const bad of ["[", "*missing", ": foo"]) {
      const result = commandOverrideLayer(["language"], { language: bad });
      expect(result.ok).toBe(false);
    }
  });
});
