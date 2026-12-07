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
