import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadHostConfig } from "../host-config.ts";
import { diffReports, type EvalReport, runEvalSuite } from "./harness.ts";

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value || value.startsWith("-")) {
    console.error(`Missing value for ${flag}`);
    process.exit(1);
  }
  return value;
}

function parseArgs(argv: string[]) {
  let casesDir: string | undefined;
  let baseline: string | undefined;
  let out: string | undefined;
  let verify: boolean | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--baseline") baseline = requireValue(argv, ++i, "--baseline");
    else if (arg === "--out") out = requireValue(argv, ++i, "--out");
    else if (arg === "--verify") verify = true;
    else if (arg === "--no-verify") verify = false;
    else if (arg.startsWith("-")) {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    } else casesDir = arg;
  }
  return { casesDir, baseline, out, verify };
}

const args = parseArgs(process.argv.slice(2));
if (!args.casesDir) {
  console.error(
    "Usage: bun apps/server/src/eval/cli.ts <casesDir> [--baseline <report.json>] [--out <report.json>] [--verify|--no-verify]",
  );
  process.exit(1);
}

const loaded = await loadHostConfig("runner", process.env);
if (!loaded.ok || !loaded.value.models) {
  console.error(
    loaded.ok
      ? "CRUNCH_IT_CONFIG must define `models` (review and summary) to run eval."
      : loaded.error,
  );
  process.exit(1);
}

const report = await runEvalSuite(resolve(args.casesDir), loaded.value.models, {
  verify: args.verify,
  prices: loaded.value.prices,
});

const judged = (c: EvalReport["cases"][number]) =>
  c.score.resolutionsTotal === 0
    ? ""
    : ` judged=${c.score.resolutionHits}/${c.score.resolutionsTotal} (${Object.entries(
        c.judgements,
      )
        .map(([id, status]) => `${id}: ${status}`)
        .join(", ")})`;
for (const c of report.cases) {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  console.log(
    `${c.name.padEnd(24)} stop=${c.stopReason.padEnd(10)} recall=${pct(c.score.recall).padStart(4)} precision=${pct(c.score.precision).padStart(4)} violations=${c.score.mustNotFindViolations}${judged(c)} tokens=${c.totalTokens}${c.error ? ` error=${c.error}` : ""}`,
  );
}
const costSuffix =
  report.summary.totalCostUsd !== undefined
    ? ` cost=$${report.summary.totalCostUsd.toFixed(4)}`
    : "";
const errorSuffix =
  report.summary.erroredCases > 0
    ? ` errored=${report.summary.erroredCases} (excluded from pooled recall)`
    : "";
console.log(
  `\nSummary: recall=${Math.round(report.summary.recall * 100)}% precision=${Math.round(report.summary.precision * 100)}% anchored=${Math.round(report.summary.anchoredRate * 100)}% violations=${report.summary.mustNotFindViolations} judged=${report.summary.resolutionHits}/${report.summary.resolutionsTotal} tokens=${report.summary.totalTokens}${costSuffix}${errorSuffix}`,
);

if (args.baseline) {
  const base = JSON.parse(
    readFileSync(resolve(args.baseline), "utf8"),
  ) as EvalReport;
  const delta = diffReports(report, base);
  console.log(
    `Delta vs baseline: recall=${(delta.recallDelta * 100).toFixed(1)}pp precision=${(delta.precisionDelta * 100).toFixed(1)}pp violations=${delta.violationsDelta} tokens=${delta.tokensDelta}`,
  );
}

if (args.out) {
  writeFileSync(resolve(args.out), `${JSON.stringify(report, null, 2)}\n`);
}
