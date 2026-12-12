export type DiffLine = { old?: number; new?: number };

export type DiffLineIndex = {
  byOld: Map<number, DiffLine>;
  byNew: Map<number, DiffLine>;
};

const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Indexes every line in a unified diff patch by its old and new file line
 * numbers. Shared by diff rendering, Finding validation, and GitLab anchoring.
 */
export function diffLineIndex(patch: string): DiffLineIndex {
  const byOld = new Map<number, DiffLine>();
  const byNew = new Map<number, DiffLine>();
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const text of patch.split("\n")) {
    const header = hunkHeader.exec(text);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || text === "") continue;
    const kind = text[0];
    if (kind === " ") {
      const line = { old: oldLine++, new: newLine++ };
      byOld.set(line.old, line);
      byNew.set(line.new, line);
    } else if (kind === "-") {
      const line = { old: oldLine++ };
      byOld.set(line.old, line);
    } else if (kind === "+") {
      const line = { new: newLine++ };
      byNew.set(line.new, line);
    }
  }
  return { byOld, byNew };
}

/** Formats line numbers into compact contiguous ranges, e.g. `1-3, 10, 40-52`. */
export function formatLineRanges(lines: Iterable<number>): string {
  const sorted = [...lines].sort((a, b) => a - b);
  if (sorted.length === 0) return "none";
  const ranges: string[] = [];
  let start = sorted[0] as number;
  let end = start;
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i] as number;
    if (next === end + 1) {
      end = next;
    } else {
      ranges.push(start === end ? String(start) : `${start}-${end}`);
      start = next;
      end = next;
    }
  }
  ranges.push(start === end ? String(start) : `${start}-${end}`);
  return ranges.join(", ");
}

/**
 * Prefixes every hunk line in a unified diff patch with its explicit old and
 * new line numbers (`old new | <line>`). Hunk headers, `\ No newline…` markers,
 * and empty (binary) patches are preserved as-is.
 */
export function numberDiffPatch(patch: string): string {
  if (patch === "") return "";
  const index = diffLineIndex(patch);
  let maxOld = 0;
  for (const n of index.byOld.keys()) if (n > maxOld) maxOld = n;
  let maxNew = 0;
  for (const n of index.byNew.keys()) if (n > maxNew) maxNew = n;
  const oldW = Math.max(1, String(maxOld).length);
  const newW = Math.max(1, String(maxNew).length);
  const padOld = (n?: number) =>
    n === undefined ? " ".repeat(oldW) : String(n).padStart(oldW, " ");
  const padNew = (n?: number) =>
    n === undefined ? " ".repeat(newW) : String(n).padStart(newW, " ");

  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  return patch
    .split("\n")
    .map((text) => {
      const header = hunkHeader.exec(text);
      if (header) {
        oldLine = Number(header[1]);
        newLine = Number(header[2]);
        inHunk = true;
        return text;
      }
      if (!inHunk || text === "") return text;
      const kind = text[0];
      if (kind === " ") {
        return `${padOld(oldLine++)} ${padNew(newLine++)} | ${text}`;
      }
      if (kind === "-") {
        return `${padOld(oldLine++)} ${padNew(undefined)} | ${text}`;
      }
      if (kind === "+") {
        return `${padOld(undefined)} ${padNew(newLine++)} | ${text}`;
      }
      return text;
    })
    .join("\n");
}
