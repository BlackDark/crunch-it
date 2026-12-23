import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  scenarioKeyEnv,
  startScenarioModel,
} from "../engine/scenario-model.ts";
import { sampleSnapshot } from "../test-support/run-dir.ts";
import { diffReports, runEvalSuite, scoreCase } from "./harness.ts";

const casesDir = fileURLToPath(new URL("./cases", import.meta.url));

describe("eval harness", () => {
  it("scores recall, precision, violations, and anchor validity deterministically", () => {
    const score = scoreCase(
      sampleSnapshot,
      [
        {
          severity: "high",
          title: "Off by one",
          category: "bug",
          path: "src/app.ts",
          startLine: 2,
          endLine: 2,
          side: "new",
          message: "Runs n + 1 times.",
        },
        {
          severity: "nit",
          title: "Nit",
          category: "style",
          path: "src/app.ts",
          startLine: 3,
          endLine: 3,
          side: "new",
          message: "Noise.",
        },
      ],
      {
        mustFind: [
          { path: "src/app.ts", startLine: 2, endLine: 2, minSeverity: "high" },
        ],
        mustNotFind: [{ path: "src/app.ts", startLine: 3, endLine: 3 }],
      },
    );
    expect(score).toEqual({
      mustFindHits: 1,
      mustFindTotal: 1,
      matchedFindings: 1,
      recall: 1,
      mustNotFindViolations: 1,
      findingsTotal: 2,
      anchoredCount: 2,
      precision: 0.5,
      resolutionHits: 0,
      resolutionsTotal: 0,
    });

    // Duplicate findings on the same expected line only match 1-to-1, lowering precision.
    const dupScore = scoreCase(
      sampleSnapshot,
      [
        {
          severity: "high",
          title: "Bug 1",
          category: "bug",
          path: "src/app.ts",
          startLine: 2,
          endLine: 2,
          side: "new",
          message: "First.",
        },
        {
          severity: "high",
          title: "Bug 2",
          category: "bug",
          path: "src/app.ts",
          startLine: 2,
          endLine: 2,
          side: "new",
          message: "Duplicate.",
        },
      ],
      {
        mustFind: [
          { path: "src/app.ts", startLine: 2, endLine: 2, minSeverity: "high" },
        ],
        mustNotFind: [],
      },
    );
    expect(dupScore).toMatchObject({
      mustFindHits: 1,
      matchedFindings: 1,
      recall: 1,
      precision: 0.5,
    });
  });

  it("runs the committed synthetic eval suite against a scenario model and diffs baselines", async () => {
    const model = await startScenarioModel({
      replies: [
        {
          toolCalls: [
            {
              name: "submit_finding",
              args: {
                severity: "high",
                title: "Out of bounds loop",
                category: "bug",
                path: "src/count.ts",
                startLine: 3,
                endLine: 3,
                side: "new",
                message: "`i <= items.length` reads past the end of `items`.",
              },
            },
          ],
        },
        { text: "Done." },
        { text: "Walkthrough." },
      ],
    });
    onTestFinished(model.close);
    vi.stubEnv(scenarioKeyEnv, "scenario");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const report = await runEvalSuite(casesDir, model.models);
    expect(report.cases).toHaveLength(1);
    expect(report.cases[0]?.name).toBe("off-by-one");
    expect(report.cases[0]?.usageByRole.review?.totalTokens).toBeGreaterThan(0);
    expect(report.summary).toMatchObject({
      recall: 1,
      precision: 1,
      mustNotFindViolations: 0,
      anchoredRate: 1,
      erroredCases: 0,
    });
    const delta = diffReports(report, {
      ...report,
      summary: { ...report.summary, recall: 0.5, totalTokens: 0 },
    });
    expect(delta.recallDelta).toBeCloseTo(0.5);
    expect(delta.tokensDelta).toBeGreaterThan(0);
  });

  it("scores what the model says about open Findings", async () => {
    const resolve = (status: "fixed" | "open") => ({
      toolCalls: [
        { name: "resolve_finding", args: { findingId: "1", status } },
      ],
    });
    const rest = [{ text: "Done." }, { text: "Guide." }, { text: "Walk." }];
    // In directory order: judged right, never judged, judged wrong.
    const model = await startScenarioModel({
      replies: [resolve("fixed"), ...rest, ...rest, resolve("fixed"), ...rest],
    });
    onTestFinished(model.close);
    vi.stubEnv(scenarioKeyEnv, "scenario");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const report = await runEvalSuite(
      fileURLToPath(new URL("./cases/resolutions", import.meta.url)),
      model.models,
    );

    expect(report.cases.map((c) => [c.name, c.judgements])).toEqual([
      ["fixed-as-proposed", { "1": "fixed" }],
      ["fixed-differently", { "1": "unjudged" }],
      ["not-fixed", { "1": "fixed" }],
    ]);
    expect(report.summary).toMatchObject({
      resolutionHits: 1,
      resolutionsTotal: 3,
      erroredCases: 0,
    });
  });
});
