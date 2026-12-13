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

const strippedSegments = new Set(["src", "__tests__", "test", "tests"]);

/** Normalises a file's directory so source files and their neighbour or top-level tests stay together. */
export function moduleKey(path: string): string {
  const dir = dirname(path);
  if (dir === ".") return ".";
  const parts = dir.split("/").filter((part) => !strippedSegments.has(part));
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

  const targetBuckets = Math.min(
    limits.maxCohorts,
    Math.max(
      Math.ceil(snapshot.diff.length / limits.maxFiles),
      Math.ceil(totalLines / limits.maxLines),
    ),
  );
  if (targetBuckets <= 1) return [snapshot];

  const byModule = new Map<string, { file: DiffFile; lines: number }[]>();
  for (const item of fileLines) {
    const key = moduleKey(item.file.newPath ?? item.file.oldPath ?? "");
    const list = byModule.get(key) ?? [];
    list.push(item);
    byModule.set(key, list);
  }
  const maxGroupFiles = Math.ceil(snapshot.diff.length / targetBuckets);
  const maxGroupLines = Math.max(1, Math.ceil(totalLines / targetBuckets));
  // Split oversized single-module groups into file-level units so no bucket gets skewed.
  const units: { files: DiffFile[]; lines: number }[] = [];
  for (const key of [...byModule.keys()].sort()) {
    const group = byModule.get(key) ?? [];
    const groupLines = group.reduce((s, item) => s + item.lines, 0);
    if (group.length <= maxGroupFiles && groupLines <= maxGroupLines) {
      units.push({ files: group.map((g) => g.file), lines: groupLines });
    } else {
      for (const item of group)
        units.push({ files: [item.file], lines: item.lines });
    }
  }
  // Place largest units first into the least-loaded bucket (normalized by files + lines).
  units.sort((a, b) => b.lines - a.lines || b.files.length - a.files.length);
  const avgFiles = Math.max(1, snapshot.diff.length / targetBuckets);
  const avgLines = Math.max(1, totalLines / targetBuckets);
  const buckets: { files: DiffFile[]; lines: number }[] = Array.from(
    { length: targetBuckets },
    () => ({ files: [], lines: 0 }),
  );
  for (const unit of units) {
    let best = buckets[0] as { files: DiffFile[]; lines: number };
    let bestLoad = best.files.length / avgFiles + best.lines / avgLines;
    for (let i = 1; i < buckets.length; i++) {
      const candidate = buckets[i] as { files: DiffFile[]; lines: number };
      const load =
        candidate.files.length / avgFiles + candidate.lines / avgLines;
      if (load < bestLoad) {
        best = candidate;
        bestLoad = load;
      }
    }
    best.files.push(...unit.files);
    best.lines += unit.lines;
  }
  const nonEmpty = buckets.filter((b) => b.files.length > 0);
  if (nonEmpty.length <= 1) return [snapshot];
  const views = nonEmpty.map((bucket) => cohortView(snapshot, bucket.files));
  const assignedIds = new Set(
    views.flatMap((v) => v.openFindings.map((f) => f.id)),
  );
  const orphaned = snapshot.openFindings.filter((f) => !assignedIds.has(f.id));
  if (orphaned.length > 0) {
    const last = views[views.length - 1] as RunSnapshot;
    views[views.length - 1] = {
      ...last,
      openFindings: [...last.openFindings, ...orphaned],
    };
  }
  return views;
}

const severityRank = (severity: Finding["severity"]) =>
  severities.indexOf(severity);

/**
 * Deduplicates exact duplicate Findings on the same `(path, side, startLine,
 * endLine, category, normalised title)`, keeping the highest severity (or the
 * first on a tie). Distinct problems on the same range are kept.
 */
export function dedupeFindings(findings: readonly Finding[]): Finding[] {
  const kept: Finding[] = [];
  for (const candidate of findings) {
    const normTitle = candidate.title.trim().toLowerCase();
    const existingIndex = kept.findIndex(
      (other) =>
        other.path === candidate.path &&
        other.side === candidate.side &&
        other.category === candidate.category &&
        other.startLine === candidate.startLine &&
        other.endLine === candidate.endLine &&
        other.title.trim().toLowerCase() === normTitle,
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
