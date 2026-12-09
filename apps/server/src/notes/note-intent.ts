import { maxLearningLength } from "@crunch-it/core";

export type Command = "review" | "full_review" | "pause" | "resume";

export type LearningCommand =
  | { action: "learn"; rule: string }
  | { action: "accept"; id: number }
  | { action: "forget"; id: number }
  | { action: "list" }
  | { action: "reset" }
  | { action: "malformed"; command: string; reason: string };

/** The longest rule `learn` takes. */
export const maxRuleLength = maxLearningLength;

export type NoteIntent =
  | { kind: "command"; command: Command; overrides: Record<string, string> }
  | { kind: "learning"; command: LearningCommand }
  | { kind: "question" }
  | { kind: "thread_reply" }
  | { kind: "ignore" };

const fencedCode =
  /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm;
const inlineCode = /(`+)[\s\S]*?\1/g;
const mention =
  /(?<![\w.`/-])@([A-Za-z0-9_][A-Za-z0-9_.-]*[A-Za-z0-9_]|[A-Za-z0-9_])/g;
const commandLine =
  /^(full\s+review|review|pause|resume)((?:\s+[^\s=]+=\S*)*)\s*(?:\n|$)/i;

const commands: Record<string, Command> = {
  review: "review",
  "full review": "full_review",
  pause: "pause",
  resume: "resume",
};

function parseCommand(text: string): NoteIntent | undefined {
  const match = commandLine.exec(text);
  if (!match?.[1]) return undefined;
  const command = commands[match[1].toLowerCase().replace(/\s+/g, " ")];
  if (!command) return undefined;
  const overrides = Object.fromEntries(
    (match[2] ?? "")
      .trim()
      .split(/\s+/)
      .filter((pair) => pair !== "")
      .map((pair) => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
  );
  return { kind: "command", command, overrides };
}

const learningLine =
  /^(learnings|reset-learnings|learn|forget)(?=\s|$)([^\n]*)/i;
const learningId = /^#?(\d+)$/;

/**
 * Learning commands. `masked` hides code, `raw` is the same text with it, so
 * the rule of `learn` keeps its code spans.
 */
function parseLearning(
  masked: string,
  raw: string,
): LearningCommand | undefined {
  const match = learningLine.exec(masked);
  if (!match?.[1]) return undefined;
  const word = match[1].toLowerCase();
  const rest = (match[2] ?? "").trim();
  const malformed = (command: string, reason: string) =>
    ({ action: "malformed", command, reason }) as const;
  const id = (command: string, text: string) => {
    const parsed = Number(learningId.exec(text)?.[1]);
    return !Number.isSafeInteger(parsed)
      ? malformed(
          command,
          `\`${command}\` takes one Learning id, such as \`${command} 12\`.`,
        )
      : parsed;
  };
  if (word === "learnings" || word === "reset-learnings")
    return rest === ""
      ? { action: word === "learnings" ? "list" : "reset" }
      : undefined;
  if (word === "forget") {
    const forgotten = id("forget", rest);
    return typeof forgotten === "number"
      ? { action: "forget", id: forgotten }
      : forgotten;
  }
  const rule = raw.slice(match.index + "learn".length).trim();
  if (/^accept(\s|$)/i.test(rule)) {
    const accepted = id("learn accept", rule.slice("accept".length).trim());
    return typeof accepted === "number"
      ? { action: "accept", id: accepted }
      : accepted;
  }
  if (rule === "") return malformed("learn", "`learn` needs a rule after it.");
  if (rule.length > maxRuleLength)
    return malformed(
      "learn",
      `A rule has at most ${maxRuleLength} characters; this one has ${rule.length}.`,
    );
  if (rule.includes("\u0000"))
    return malformed("learn", "A rule cannot contain a NUL character.");
  return { action: "learn", rule };
}

/** Blanks code spans and blocks, keeping offsets and line breaks. */
const mask = (text: string) =>
  text
    .replace(fencedCode, (code) => code.replace(/[^\n]/g, " "))
    .replace(inlineCode, (code) => code.replace(/[^\n]/g, " "));

/**
 * What a note asks of the Bot User: a command or a question after a mention,
 * or, inside a bot Thread, a reply that needs no mention unless it mentions
 * someone else.
 */
export function noteIntent(note: {
  body: string;
  botUsername: string;
  botThread: boolean;
}): NoteIntent {
  const text = mask(note.body);
  const bot = note.botUsername.toLowerCase();
  const mentions = [...text.matchAll(mention)];
  const botMention = mentions.find((m) => m[1]?.toLowerCase() === bot);
  if (botMention) {
    const end = (botMention.index ?? 0) + botMention[0].length;
    const lead = text.slice(end).length - text.slice(end).trimStart().length;
    const after = text.slice(end + lead).trimEnd();
    if (after === "") return { kind: "ignore" };
    const learning = parseLearning(after, note.body.slice(end + lead));
    if (learning) return { kind: "learning", command: learning };
    return parseCommand(after) ?? { kind: "question" };
  }
  if (!note.botThread || mentions.length > 0) return { kind: "ignore" };
  return { kind: "thread_reply" };
}
