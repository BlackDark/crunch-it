export type Command = "review" | "full_review" | "pause" | "resume";

export type NoteIntent =
  | { kind: "command"; command: Command; overrides: Record<string, string> }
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
  const text = note.body.replace(fencedCode, "").replace(inlineCode, "");
  const bot = note.botUsername.toLowerCase();
  const mentions = [...text.matchAll(mention)];
  const botMention = mentions.find((m) => m[1]?.toLowerCase() === bot);
  if (botMention) {
    const after = text
      .slice((botMention.index ?? 0) + botMention[0].length)
      .trim();
    if (after === "") return { kind: "ignore" };
    return parseCommand(after) ?? { kind: "question" };
  }
  if (!note.botThread || mentions.length > 0) return { kind: "ignore" };
  return { kind: "thread_reply" };
}
