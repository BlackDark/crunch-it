import { type DiffLine, diffLineIndex, type Finding } from "@crunch-it/core";
import type { DiffRefs, GitlabDiff, Position } from "../forge/gitlab.ts";

/**
 * The diff position of a Finding's last line, or undefined when any of its
 * lines is outside the hunks of the merge request diff. GitLab accepts any
 * position on create and drops a bad one on publish, so this is the only check.
 */
export function anchor(
  finding: Finding,
  diffs: GitlabDiff[],
  refs: DiffRefs,
): Position | undefined {
  const file = diffs.find((diff) =>
    finding.side === "new"
      ? diff.new_path === finding.path && !diff.deleted_file
      : diff.old_path === finding.path && !diff.new_file,
  );
  if (!file || finding.endLine < finding.startLine) return undefined;
  const lines = diffLineIndex(file.diff);
  const side = finding.side === "new" ? lines.byNew : lines.byOld;
  for (let line = finding.startLine; line <= finding.endLine; line++) {
    if (!side.has(line)) return undefined;
  }
  const last = side.get(finding.endLine) as DiffLine;
  return {
    position_type: "text",
    base_sha: refs.base_sha,
    start_sha: refs.start_sha,
    head_sha: refs.head_sha,
    old_path: file.old_path,
    new_path: file.new_path,
    ...(last.old === undefined ? {} : { old_line: last.old }),
    ...(last.new === undefined ? {} : { new_line: last.new }),
  };
}
