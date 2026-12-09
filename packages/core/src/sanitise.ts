export const statusMarker = "crunch-it:status";
export const findingMarker = (findingId: string) =>
  `crunch-it:finding:${findingId}`;
export const replyMarker = (runId: number, discussionId: string) =>
  `crunch-it:reply:${runId}:${discussionId}`;
export const refusalMarker = (eventId: number) =>
  `crunch-it:refusal:${eventId}`;
/** The answer to an accepted command. */
export const commandMarker = (eventId: number) =>
  `crunch-it:command:${eventId}`;
/** The reply that proposes a pending Learning. */
export const learningMarker = (learningId: number) =>
  `crunch-it:learning:${learningId}`;

const hiddenMarkerLine = /^<!-- (crunch-it:[\w:.-]+) -->$/;
const quickAction = /^([ \t]*)\/(?=[A-Za-z])/;
const backtickFence = /^(`{3,})([^`]*)$/;
const anyFence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// Lines where CommonMark may not read a column-zero backtick line as a fence:
// HTML blocks and link reference definitions (whose titles span lines).
const fenceAmbiguity = /^ {0,3}(<|\[[^\]]*\]:)/;

function stripMarkers(text: string) {
  let current = text;
  for (;;) {
    const next = current.replace(/<!--|--!?>|crunch-it:/g, "");
    if (next === current) return current;
    current = next;
  }
}

function clean(text: string) {
  return stripMarkers(text.replaceAll("\r", ""));
}

/**
 * Indexes of lines inside column-zero backtick fences that are closed by a
 * column-zero backtick run at least as long. GitLab's quick action extractor
 * treats those as code (docs/gitlab-behaviour.md, Q13); every other fence
 * shape is treated as text, so its quick actions are neutralised.
 */
function codeLines(lines: string[]) {
  const code = new Set<number>();
  let open: { length: number; from: number } | undefined;
  lines.forEach((line, index) => {
    const match = backtickFence.exec(line);
    if (open === undefined) {
      if (match?.[1]) open = { length: match[1].length, from: index };
      return;
    }
    if (match?.[1] && match[1].length >= open.length && !match[2]?.trim()) {
      for (let i = open.from + 1; i < index; i++) code.add(i);
      open = undefined;
    }
  });
  return code;
}

function neutralise(text: string, trustFences: boolean) {
  const lines = text.split("\n");
  const code = trustFences ? codeLines(lines) : new Set<number>();
  return lines
    .map((line, index) =>
      code.has(index) ? line : line.replace(quickAction, "$1\\/"),
    )
    .join("\n");
}

function closeFences(text: string) {
  let open: { char: string; length: number } | undefined;
  for (const line of text.split("\n")) {
    const match = anyFence.exec(line);
    if (!match?.[1]) continue;
    const char = match[1][0] as string;
    const length = match[1].length;
    const rest = match[2] ?? "";
    if (open === undefined) {
      if (char === "`" && rest.includes("`")) continue;
      open = { char, length };
    } else if (
      char === open.char &&
      length >= open.length &&
      rest.trim() === ""
    ) {
      open = undefined;
    }
  }
  return open ? `${text}\n${open.char.repeat(open.length)}` : text;
}

function sanitiseSegment(text: string) {
  const cleaned = clean(text);
  const trustFences = !cleaned
    .split("\n")
    .some((line) => fenceAmbiguity.test(line));
  return closeFences(neutralise(cleaned, trustFences));
}

function longestRun(text: string, char: string) {
  let longest = 0;
  for (const run of text.match(new RegExp(`\\${char}+`, "g")) ?? [])
    longest = Math.max(longest, run.length);
  return longest;
}

export type Suggestion = {
  replacement: string;
  /** Lines above the note's line that the replacement also covers. */
  linesAbove: number;
};

function suggestionBlock(suggestion: Suggestion) {
  const replacement = clean(suggestion.replacement);
  const fence = "`".repeat(Math.max(3, longestRun(replacement, "`") + 1));
  return `${fence}suggestion:-${suggestion.linesAbove}+0\n${replacement}\n${fence}`;
}

/** A plain code block that no content can close. */
export function codeBlock(text: string) {
  const content = clean(text);
  const fence = "`".repeat(Math.max(3, longestRun(content, "`") + 1));
  return `${fence}\n${content}\n${fence}`;
}

export type NoteParts = {
  /** Text in order; each is sanitised and fence-balanced on its own. */
  segments: string[];
  suggestion?: Suggestion;
  /** One of the `*Marker` values; it goes on the last line. */
  marker: string;
};

/**
 * Renders a note body the Bot User may post (ADR 0002): content cannot run a
 * quick action, leak a fence into the next segment or carry a marker.
 */
export function renderNote(parts: NoteParts) {
  const blocks = parts.segments.map(sanitiseSegment);
  if (parts.suggestion) blocks.push(suggestionBlock(parts.suggestion));
  const content = neutralise(blocks.join("\n\n"), true);
  return `${content}\n\n<!-- ${parts.marker} -->`;
}

export function noteMarker(body: string) {
  const lines = body.trimEnd().split("\n");
  return hiddenMarkerLine.exec(lines.at(-1)?.trim() ?? "")?.[1];
}
