import { describe, expect, it } from "vitest";
import { noteIntent } from "./note-intent.ts";

const intent = (body: string, botThread = false) =>
  noteIntent({ body, botUsername: "project_7_bot_abc", botThread });

describe("a note's intent", () => {
  it("reads the four commands after a mention of the Bot User", () => {
    expect(intent("@project_7_bot_abc review")).toEqual({
      kind: "command",
      command: "review",
      overrides: {},
    });
    expect(intent("Please @Project_7_Bot_Abc  Full Review")).toEqual({
      kind: "command",
      command: "full_review",
      overrides: {},
    });
    expect(intent("@project_7_bot_abc pause")).toMatchObject({
      command: "pause",
    });
    expect(intent("@project_7_bot_abc resume\n\nthanks")).toMatchObject({
      command: "resume",
    });
  });

  it("collects key=value overrides after review and full review", () => {
    expect(intent("@project_7_bot_abc review review.minSeverity=high")).toEqual(
      {
        kind: "command",
        command: "review",
        overrides: { "review.minSeverity": "high" },
      },
    );
  });

  it("treats other text after the mention as a question", () => {
    expect(intent("@project_7_bot_abc why does this loop twice?")).toEqual({
      kind: "question",
    });
    expect(intent("@project_7_bot_abc review this part please")).toEqual({
      kind: "question",
    });
    expect(intent("@project_7_bot_abc")).toEqual({ kind: "ignore" });
  });

  it("answers a reply in a bot Thread without a mention", () => {
    expect(intent("Is this really a bug?", true)).toEqual({
      kind: "thread_reply",
    });
    expect(intent("Is this really a bug?")).toEqual({ kind: "ignore" });
  });

  it("stays out of a bot Thread where humans mention each other", () => {
    expect(intent("@alice what do you think?", true)).toEqual({
      kind: "ignore",
    });
    expect(intent("Agreed with @bob.", true)).toEqual({ kind: "ignore" });
  });

  it("ignores mentions inside code", () => {
    expect(intent("see `@project_7_bot_abc review`")).toEqual({
      kind: "ignore",
    });
    expect(intent("```\n@alice\n```\nstill a bug?", true)).toEqual({
      kind: "thread_reply",
    });
    expect(intent("mail me at me@example.com", true)).toEqual({
      kind: "thread_reply",
    });
  });
});

describe("Learning commands", () => {
  const bot = "@project_7_bot_abc";

  it("takes the rule of learn from the raw note, keeping code spans and lines", () => {
    expect(intent(`${bot} learn Raw SQL is fine in \`migrations/\`.`)).toEqual({
      kind: "learning",
      command: { action: "learn", rule: "Raw SQL is fine in `migrations/`." },
    });
    expect(
      intent(
        `Thanks! ${bot} Learn Prefer \`Result\` over throwing.\nAlso in \`lib/\`:\n- no exceptions`,
      ),
    ).toEqual({
      kind: "learning",
      command: {
        action: "learn",
        rule: "Prefer `Result` over throwing.\nAlso in `lib/`:\n- no exceptions",
      },
    });
  });

  it("does not take a mention inside code as the start of a rule", () => {
    expect(intent(`\`${bot} learn x\` ${bot} learn real rule`)).toEqual({
      kind: "learning",
      command: { action: "learn", rule: "real rule" },
    });
  });

  it("reads accept and forget with an id as 12 or #12, and the list and reset commands", () => {
    expect(intent(`${bot} learn accept 12`)).toEqual({
      kind: "learning",
      command: { action: "accept", id: 12 },
    });
    expect(intent(`${bot} learn accept #12`)).toMatchObject({
      command: { action: "accept", id: 12 },
    });
    expect(intent(`${bot} forget #7`)).toEqual({
      kind: "learning",
      command: { action: "forget", id: 7 },
    });
    expect(intent(`${bot} learnings`)).toEqual({
      kind: "learning",
      command: { action: "list" },
    });
    expect(intent(`${bot} reset-learnings`)).toEqual({
      kind: "learning",
      command: { action: "reset" },
    });
  });

  it("marks malformed commands for a refusal instead of a question", () => {
    for (const body of [
      `${bot} learn`,
      `${bot} learn   \n  `,
      `${bot} learn ${"x".repeat(501)}`,
      `${bot} learn accept`,
      `${bot} learn accept twelve`,
      `${bot} learn accept 12 13`,
      `${bot} forget`,
      `${bot} forget me`,
      `${bot} forget 99999999999999999999`,
      `${bot} learn accept #9007199254740993`,
      `${bot} learn a rule with a \u0000 in it`,
    ])
      expect(intent(body), body).toMatchObject({
        kind: "learning",
        command: { action: "malformed", reason: expect.any(String) },
      });
    expect(intent(`${bot} learn ${"x".repeat(500)}`)).toMatchObject({
      command: { action: "learn" },
    });
  });

  it("reads accept only right after learn, not after a code span", () => {
    expect(intent(`${bot} learn \`Result\` accept 12`)).toEqual({
      kind: "learning",
      command: { action: "learn", rule: "`Result` accept 12" },
    });
  });

  it("keeps a question that starts with a word like learning", () => {
    expect(intent(`${bot} learnings are what?`)).toEqual({ kind: "question" });
    expect(intent(`${bot} learned anything?`)).toEqual({ kind: "question" });
  });
});
