import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  type EngineEvent,
  type EngineModel,
  type Finding,
  type Price,
  type Resolution,
  type RunSnapshot,
  resolutionSchema,
  runSnapshotSchema,
  severities,
  type Usage,
} from "@crunch-it/core";
import { parse } from "yaml";
import { z } from "zod";
import { executeRun } from "../engine/engine.ts";
import { createAnchorValidator } from "../engine/review-tools.ts";
import { writeSnapshot } from "../engine/snapshot.ts";
import { makeRunDirectory } from "../repo-cache/repo-cache.ts";

export const expectationSchema = z.strictObject({
  path: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  category: z.string().min(1).optional(),
  minSeverity: z.enum(severities).optional(),
  note: z.string().optional(),
});

export const evalExpectedSchema = z.strictObject({
  mustFind: z.array(expectationSchema).default([]),
  mustNotFind: z.array(expectationSchema).default([]),
  /** The judgement each open Finding of the snapshot must get. */
  resolutions: z
    .array(resolutionSchema.extend({ note: z.string().optional() }))
    .default([]),
});

export type EvalExpectation = z.infer<typeof expectationSchema>;
export type EvalExpected = z.infer<typeof evalExpectedSchema>;

export type CaseScore = {
  mustFindHits: number;
  mustFindTotal: number;
  matchedFindings: number;
  recall: number;
  mustNotFindViolations: number;
  findingsTotal: number;
  anchoredCount: number;
  precision: number;
  resolutionHits: number;
  resolutionsTotal: number;
};

export type RoleUsageSummary = {
  input: number;
  output: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd?: number;
};

export type CaseReport = {
  name: string;
  stopReason: string;
  error?: string;
  score: CaseScore;
  /** What the model reported, to read why a score is low. */
  findings: Finding[];
  /** What the model said about each expected open Finding; `unjudged` when nothing. */
  judgements: Record<string, Resolution["status"] | "unjudged">;
  tokensByRole: Record<string, number>;
  usageByRole: Record<string, RoleUsageSummary>;
  totalTokens: number;
  costUsd?: number;
  verifyError?: string;
};

export type EvalReport = {
  cases: CaseReport[];
  summary: {
    recall: number;
    precision: number;
    mustNotFindViolations: number;
    anchoredRate: number;
    resolutionHits: number;
    resolutionsTotal: number;
    totalTokens: number;
    totalCostUsd?: number;
    erroredCases: number;
  };
};

const severityRank = (s: Finding["severity"]) => severities.indexOf(s);

function matchesExpectation(finding: Finding, exp: EvalExpectation): boolean {
  if (finding.path !== exp.path) return false;
  if (finding.startLine > exp.endLine || finding.endLine < exp.startLine)
    return false;
  if (exp.category !== undefined && finding.category !== exp.category)
    return false;
  if (
    exp.minSeverity !== undefined &&
    severityRank(finding.severity) > severityRank(exp.minSeverity)
  )
    return false;
  return true;
}

/**
 * Deterministic recall/precision/anchor scoring by path and line-range overlap
 * using greedy 1-to-1 matching so duplicate findings lower precision and one
 * finding cannot satisfy multiple expectations.
 */
export function scoreCase(
  snapshot: RunSnapshot,
  findings: readonly Finding[],
  expected: z.input<typeof evalExpectedSchema>,
  resolutions: readonly Resolution[] = [],
): CaseScore {
  const validateAnchor = createAnchorValidator(snapshot);
  const anchoredCount = findings.filter(
    (f) => validateAnchor(f) === undefined,
  ).length;
  const usedFindings = new Set<number>();
  let mustFindHits = 0;
  const { mustFind = [], mustNotFind = [] } = expected;
  const judged = judgements(expected.resolutions, resolutions);
  for (const exp of mustFind) {
    const matchIndex = findings.findIndex(
      (f, i) => !usedFindings.has(i) && matchesExpectation(f, exp),
    );
    if (matchIndex !== -1) {
      usedFindings.add(matchIndex);
      mustFindHits += 1;
    }
  }
  const matchedFindings = usedFindings.size;
  const mustNotFindViolations = findings.filter((f) =>
    mustNotFind.some((exp) => matchesExpectation(f, exp)),
  ).length;
  const recall = mustFind.length === 0 ? 1 : mustFindHits / mustFind.length;
  const precision =
    findings.length === 0
      ? mustFind.length === 0
        ? 1
        : 0
      : matchedFindings / findings.length;
  return {
    mustFindHits,
    mustFindTotal: mustFind.length,
    matchedFindings,
    recall,
    mustNotFindViolations,
    findingsTotal: findings.length,
    anchoredCount,
    precision,
    resolutionHits: (expected.resolutions ?? []).filter(
      (exp) => judged[exp.findingId] === exp.status,
    ).length,
    resolutionsTotal: expected.resolutions?.length ?? 0,
  };
}

/** The worker resolves a thread on any `fixed`, so `fixed` wins over `open`. */
function judgements(
  expected: readonly { findingId: string }[] = [],
  resolutions: readonly Resolution[],
): CaseReport["judgements"] {
  return Object.fromEntries(
    expected.map(({ findingId }) => {
      const said = resolutions
        .filter((r) => r.findingId === findingId)
        .map((r) => r.status);
      return [
        findingId,
        said.includes("fixed") ? "fixed" : (said[0] ?? "unjudged"),
      ];
    }),
  );
}

export function summariseReport(cases: CaseReport[]): EvalReport {
  const mustFindHits = cases.reduce((s, c) => s + c.score.mustFindHits, 0);
  const mustFindTotal = cases.reduce((s, c) => s + c.score.mustFindTotal, 0);
  const matchedFindings = cases.reduce(
    (s, c) => s + c.score.matchedFindings,
    0,
  );
  const findingsTotal = cases.reduce((s, c) => s + c.score.findingsTotal, 0);
  const anchoredCount = cases.reduce((s, c) => s + c.score.anchoredCount, 0);
  const mustNotFindViolations = cases.reduce(
    (s, c) => s + c.score.mustNotFindViolations,
    0,
  );
  const totalTokens = cases.reduce((s, c) => s + c.totalTokens, 0);
  const erroredCases = cases.filter(
    (c) => c.error !== undefined || c.stopReason === "error",
  ).length;
  const priced = cases.filter((c) => c.costUsd !== undefined);
  const totalCostUsd =
    priced.length > 0
      ? priced.reduce((s, c) => s + (c.costUsd ?? 0), 0)
      : undefined;
  const precision =
    findingsTotal === 0
      ? mustFindTotal === 0
        ? 1
        : 0
      : matchedFindings / findingsTotal;
  return {
    cases,
    summary: {
      recall: mustFindTotal === 0 ? 1 : mustFindHits / mustFindTotal,
      precision,
      mustNotFindViolations,
      anchoredRate: findingsTotal === 0 ? 1 : anchoredCount / findingsTotal,
      resolutionHits: cases.reduce((s, c) => s + c.score.resolutionHits, 0),
      resolutionsTotal: cases.reduce((s, c) => s + c.score.resolutionsTotal, 0),
      totalTokens,
      ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
      erroredCases,
    },
  };
}

export function diffReports(current: EvalReport, baseline: EvalReport) {
  return {
    recallDelta: current.summary.recall - baseline.summary.recall,
    precisionDelta: current.summary.precision - baseline.summary.precision,
    violationsDelta:
      current.summary.mustNotFindViolations -
      baseline.summary.mustNotFindViolations,
    tokensDelta: current.summary.totalTokens - baseline.summary.totalTokens,
    ...(current.summary.totalCostUsd !== undefined &&
    baseline.summary.totalCostUsd !== undefined
      ? {
          costDelta:
            current.summary.totalCostUsd - baseline.summary.totalCostUsd,
        }
      : {}),
  };
}

function usageCostUsd(
  usage: RoleUsageSummary,
  price?: Price,
): number | undefined {
  if (!price) return undefined;
  return (
    (usage.input * price.input +
      usage.output * price.output +
      usage.cachedTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite) /
    1_000_000
  );
}

export type EvalModels = {
  review: EngineModel;
  summary: EngineModel;
};

export async function runEvalCase(
  caseDir: string,
  models: EvalModels,
  options: {
    verify?: boolean;
    maxTurns?: number;
    maxTokens?: number;
    prices?: Record<string, Price>;
  } = {},
): Promise<CaseReport> {
  const rawSnapshot = JSON.parse(
    readFileSync(join(caseDir, "snapshot.json"), "utf8"),
  );
  const parsed = runSnapshotSchema.parse(rawSnapshot);
  const snapshot: RunSnapshot =
    options.verify === undefined
      ? parsed
      : { ...parsed, config: { ...parsed.config, verify: options.verify } };
  const expected = evalExpectedSchema.parse(
    parse(readFileSync(join(caseDir, "expected.yaml"), "utf8")),
  );

  const root = mkdtempSync(join(tmpdir(), "crunch-it-eval-"));
  try {
    const runDir = join(root, "run");
    const dir = await makeRunDirectory(runDir);
    if (existsSync(join(caseDir, "repo"))) {
      cpSync(join(caseDir, "repo"), join(dir, "repo"), { recursive: true });
    }
    if (existsSync(join(caseDir, "context"))) {
      cpSync(join(caseDir, "context"), join(dir, "context"), {
        recursive: true,
      });
    }
    writeSnapshot(join(dir, "snapshot"), snapshot);

    const findings: Finding[] = [];
    const resolutions: Resolution[] = [];
    const usage: Usage[] = [];
    let stopReason = "error";
    let verifyError: string | undefined;
    const emit = (event: EngineEvent) => {
      if (event.type === "finding") findings.push(event.finding);
      else if (event.type === "resolution") resolutions.push(event.resolution);
      else if (event.type === "usage") usage.push(event.usage);
      else if (event.type === "verify_failed") verifyError = event.error;
      else if (event.type === "end") stopReason = event.stopReason;
    };

    await executeRun(
      {
        type: "start",
        version: 1,
        kind: "review",
        runDir: dir,
        models,
        caps: {
          maxTurns: options.maxTurns ?? 30,
          maxTokens: options.maxTokens ?? 300_000,
        },
        profile: { packageDirs: [], agentFiles: [] },
        webTools: [],
        discussionIds: [],
        // Offline eval runs outside the worker/DB lifecycle.
        simulated: true,
      },
      emit,
    );

    const tokensByRole: Record<string, number> = {};
    const usageByRole: Record<string, RoleUsageSummary> = {};
    let costUsd: number | undefined;
    for (const u of usage) {
      tokensByRole[u.role] = (tokensByRole[u.role] ?? 0) + u.totalTokens;
      const prev = usageByRole[u.role] ?? {
        input: 0,
        output: 0,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
      };
      const entryCost = usageCostUsd(u, options.prices?.[u.model]);
      if (entryCost !== undefined) costUsd = (costUsd ?? 0) + entryCost;
      usageByRole[u.role] = {
        input: prev.input + u.input,
        output: prev.output + u.output,
        cachedTokens: prev.cachedTokens + u.cachedTokens,
        cacheWriteTokens: prev.cacheWriteTokens + u.cacheWriteTokens,
        totalTokens: prev.totalTokens + u.totalTokens,
        ...(entryCost !== undefined || prev.costUsd !== undefined
          ? { costUsd: (prev.costUsd ?? 0) + (entryCost ?? 0) }
          : {}),
      };
    }
    const totalTokens = usage.reduce((sum, u) => sum + u.totalTokens, 0);
    return {
      name: basename(caseDir),
      stopReason,
      score: scoreCase(snapshot, findings, expected, resolutions),
      findings,
      judgements: judgements(expected.resolutions, resolutions),
      tokensByRole,
      usageByRole,
      totalTokens,
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(verifyError ? { verifyError } : {}),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function runEvalSuite(
  casesDir: string,
  models: EvalModels,
  options: {
    verify?: boolean;
    maxTurns?: number;
    maxTokens?: number;
    prices?: Record<string, Price>;
  } = {},
): Promise<EvalReport> {
  const dirs = readdirSync(casesDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(join(casesDir, entry.name, "expected.yaml")),
    )
    .map((entry) => join(casesDir, entry.name))
    .sort();
  const reports: CaseReport[] = [];
  for (const dir of dirs) {
    try {
      reports.push(await runEvalCase(dir, models, options));
    } catch (error) {
      reports.push({
        name: basename(dir),
        stopReason: "error",
        error: error instanceof Error ? error.message : String(error),
        score: {
          mustFindHits: 0,
          mustFindTotal: 0,
          matchedFindings: 0,
          recall: 0,
          mustNotFindViolations: 0,
          findingsTotal: 0,
          anchoredCount: 0,
          precision: 0,
          resolutionHits: 0,
          resolutionsTotal: 0,
        },
        findings: [],
        judgements: {},
        tokensByRole: {},
        usageByRole: {},
        totalTokens: 0,
      });
    }
  }
  return summariseReport(reports);
}
