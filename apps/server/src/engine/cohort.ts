import { dirname } from "node:path";
import {
  type Finding,
  matchesReviewGlob,
  type RunSnapshot,
  severities,
} from "@crunch-it/core";

export const cohortDefaults = {
  triggerFiles: 15,
  triggerLines: 1_500,
  maxFiles: 12,
  maxLines: 1_200,
  maxCohorts: 6,
} as const;

export type CohortLimits = {
  triggerFiles: number;
  triggerLines: number;
  maxFiles: number;
  maxLines: number;
  maxCohorts: number;
};

type DiffFile = RunSnapshot["diff"][number];

/** Counts added and removed lines in a unified diff patch (matching `budgets.ts`). */
export function diffChangedLines(patch: string): number {
  if (patch === "") return 0;
  let count = 0;
  for (const line of patch.split("\n")) {
    if (
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---"))
    )
      count++;
  }
  return count;
}

const testSegments = new Set(["__tests__", "test", "tests"]);

/** Normalises a file's directory so source files and their neighbour tests stay together. */
export function moduleKey(path: string): string {
  const dir = dirname(path);
  if (dir === ".") return ".";
  const parts = dir.split("/").filter((part) => !testSegments.has(part));
  return parts.length === 0 ? "." : parts.join("/");
}

function cohortView(snapshot: RunSnapshot, files: DiffFile[]): RunSnapshot {
  const touched = new Set(
    files.flatMap((file) =>
      [file.oldPath, file.newPath].filter((p): p is string => p !== null),
    ),
  );
  const touchedList = [...touched];
  return {
    ...snapshot,
    diff: files,
    openFindings: snapshot.openFindings.filter((f) => touched.has(f.path)),
    config: {
      ...snapshot.config,
      pathInstructions: snapshot.config.pathInstructions.filter((entry) =>
        touchedList.some((path) => matchesReviewGlob(path, entry.path)),
      ),
    },
  };
}

/**
 * Splits a large diff into at most `limits.maxCohorts` sequential cohorts,
 * grouping neighbour modules and tests together. Returns `[snapshot]` when the
 * diff is below the trigger thresholds.
 */
export function partitionSnapshot(
  snapshot: RunSnapshot,
  limits: CohortLimits = cohortDefaults,
): RunSnapshot[] {
  const fileLines = snapshot.diff.map((file) => ({
    file,
    lines: diffChangedLines(file.patch),
  }));
  const totalLines = fileLines.reduce((sum, item) => sum + item.lines, 0);
  if (
    snapshot.diff.length <= limits.triggerFiles &&
    totalLines <= limits.triggerLines
  ) {
    return [snapshot];
  }

  const byModule = new Map<string, { file: DiffFile; lines: number }[]>();
  for (const item of fileLines) {
    const key = moduleKey(item.file.newPath ?? item.file.oldPath ?? "");
    const list = byModule.get(key) ?? [];
    list.push(item);
    byModule.set(key, list);
  }
  const ordered = [...byModule.keys()]
    .sort()
    .flatMap((key) => byModule.get(key) ?? []);

  const effectiveMaxFiles = Math.max(
    limits.maxFiles,
    Math.ceil(snapshot.diff.length / limits.maxCohorts),
  );
  const effectiveMaxLines = Math.max(
    limits.maxLines,
    Math.ceil(totalLines / limits.maxCohorts),
  );
  const buckets: { files: DiffFile[]; lines: number }[] = [];
  for (const item of ordered) {
    const last = buckets.at(-1);
    const fits =
      last !== undefined &&
      last.files.length + 1 <= effectiveMaxFiles &&
      last.lines + item.lines <= effectiveMaxLines;
    if (fits) {
      last.files.push(item.file);
      last.lines += item.lines;
    } else if (buckets.length >= limits.maxCohorts && last !== undefined) {
      last.files.push(item.file);
      last.lines += item.lines;
    } else {
      buckets.push({ files: [item.file], lines: item.lines });
    }
  }
  if (buckets.length <= 1) return [snapshot];
  return buckets.map((bucket) => cohortView(snapshot, bucket.files));
}

const severityRank = (severity: Finding["severity"]) =>
  severities.indexOf(severity);

/**
 * Deduplicates exact duplicate Findings on the same `(path, side, startLine,
 * endLine, category)`, keeping the highest severity (or the first on a tie).
 * Distinct overlapping ranges are kept so a broad Finding never masks a
 * specific one.
 */
export function dedupeFindings(findings: readonly Finding[]): Finding[] {
  const kept: Finding[] = [];
  for (const candidate of findings) {
    const existingIndex = kept.findIndex(
      (other) =>
        other.path === candidate.path &&
        other.side === candidate.side &&
        other.category === candidate.category &&
        other.startLine === candidate.startLine &&
        other.endLine === candidate.endLine,
    );
    if (existingIndex === -1) {
      kept.push(candidate);
      continue;
    }
    const existing = kept[existingIndex] as Finding;
    if (severityRank(candidate.severity) < severityRank(existing.severity)) {
      kept[existingIndex] = candidate;
    }
  }
  return kept;
}
