export type DiffLine = { old?: number; new?: number };

export type DiffLineIndex = {
  byOld: Map<number, DiffLine>;
  byNew: Map<number, DiffLine>;
};

type ParsedPatchLine = {
  text: string;
  old?: number;
  new?: number;
};

const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function* parsePatchLines(patch: string): Generator<ParsedPatchLine> {
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const text of patch.split("\n")) {
    const header = hunkHeader.exec(text);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      yield { text };
      continue;
    }
    if (!inHunk || text === "") {
      yield { text };
      continue;
    }
    const kind = text[0];
    if (kind === " ") {
      yield { text, old: oldLine++, new: newLine++ };
    } else if (kind === "-") {
      yield { text, old: oldLine++ };
    } else if (kind === "+") {
      yield { text, new: newLine++ };
    } else {
      yield { text };
    }
  }
}

/**
 * Indexes every line in a unified diff patch by its old and new file line
 * numbers. Shared by diff rendering, Finding validation, and GitLab anchoring.
 */
export function diffLineIndex(patch: string): DiffLineIndex {
  const byOld = new Map<number, DiffLine>();
  const byNew = new Map<number, DiffLine>();
  for (const line of parsePatchLines(patch)) {
    if (line.old === undefined && line.new === undefined) continue;
    const entry: DiffLine = {
      ...(line.old === undefined ? {} : { old: line.old }),
      ...(line.new === undefined ? {} : { new: line.new }),
    };
    if (line.old !== undefined) byOld.set(line.old, entry);
    if (line.new !== undefined) byNew.set(line.new, entry);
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
  const parsed = [...parsePatchLines(patch)];
  let maxOld = 0;
  let maxNew = 0;
  for (const line of parsed) {
    if (line.old !== undefined && line.old > maxOld) maxOld = line.old;
    if (line.new !== undefined && line.new > maxNew) maxNew = line.new;
  }
  const oldW = Math.max(1, String(maxOld).length);
  const newW = Math.max(1, String(maxNew).length);
  const padOld = (n?: number) =>
    n === undefined ? " ".repeat(oldW) : String(n).padStart(oldW, " ");
  const padNew = (n?: number) =>
    n === undefined ? " ".repeat(newW) : String(n).padStart(newW, " ");

  return parsed
    .map((line) =>
      line.old === undefined && line.new === undefined
        ? line.text
        : `${padOld(line.old)} ${padNew(line.new)} | ${line.text}`,
    )
    .join("\n");
}
