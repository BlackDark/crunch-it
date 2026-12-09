import { describe, expect, it } from "vitest";
import {
  findingMarker,
  noteMarker,
  renderNote,
  statusMarker,
} from "./sanitise.ts";

const note = (...segments: string[]) =>
  renderNote({ segments, marker: statusMarker });
const body = (rendered: string) =>
  rendered.slice(0, rendered.lastIndexOf("\n\n"));

describe("renderNote neutralises quick actions", () => {
  it.each([
    ["on its own line", "Fix this.\n/approve", "Fix this.\n\\/approve"],
    [
      "after leading whitespace",
      "Fix this.\n   /approve",
      "Fix this.\n   \\/approve",
    ],
    ["after a tab", "Fix this.\n\t/merge", "Fix this.\n\t\\/merge"],
    ["in upper case", "Fix this.\n/APPROVE", "Fix this.\n\\/APPROVE"],
    [
      "after a bare carriage return",
      "Fix this.\r/approve",
      "Fix this./approve",
    ],
    ["after CRLF", "Fix this.\r\n/approve", "Fix this.\n\\/approve"],
    [
      "after a closing fence",
      "```\ncode\n```\n/approve",
      "```\ncode\n```\n\\/approve",
    ],
    [
      "inside an indented fence",
      "  ```\n/approve\n  ```",
      "  ```\n\\/approve\n  ```",
    ],
    ["inside a tilde fence", "~~~\n/approve\n~~~", "~~~\n\\/approve\n~~~"],
    [
      "after a fence closed by a shorter run",
      "````\ncode\n```\n/approve",
      "````\ncode\n```\n\\/approve\n````",
    ],
    [
      "inside a fence of an HTML block",
      "<div>\n```\n</div>\n\n/approve\n```",
      "<div>\n```\n</div>\n\n\\/approve\n```",
    ],
  ])("%s", (_case, text, expected) => {
    expect(body(note(text))).toBe(expected);
  });

  it("leaves a column-zero backtick fence and code comments unchanged", () => {
    const code = "```ts\n// comment\n/etc/hosts\n```";
    expect(body(note(code))).toBe(code);
  });

  it("leaves slashes that are not quick actions alone", () => {
    const text = "See // comment and a/b.\n// not a command\n/ alone";
    expect(body(note(text))).toBe(text);
  });
});

describe("renderNote closes fences before joining segments", () => {
  it("closes an unclosed fence so the next segment cannot close it", () => {
    const rendered = note("Message.\n```", "```\n/approve");
    expect(body(rendered)).toBe("Message.\n```\n```\n\n```\n\\/approve\n```");
  });

  it("closes a tilde fence with tildes of the same length", () => {
    expect(body(note("~~~~\ncode"))).toBe("~~~~\ncode\n~~~~");
  });

  it("closes an indented fence", () => {
    expect(body(note("   ```\ncode"))).toBe("   ```\ncode\n```");
  });

  it("does not treat a backtick line with backticks in its info string as a fence", () => {
    expect(body(note("``` a`b\ntext"))).toBe("``` a`b\ntext");
  });
});

describe("renderNote suggestions", () => {
  it("wraps a suggestion in a fence longer than any backtick run inside it", () => {
    const rendered = renderNote({
      segments: ["Message.\n```"],
      suggestion: { replacement: "```\n/approve\n```", linesAbove: 2 },
      marker: findingMarker("7"),
    });
    expect(rendered).toBe(
      [
        "Message.\n```\n```",
        "````suggestion:-2+0\n```\n/approve\n```\n````",
        "<!-- crunch-it:finding:7 -->",
      ].join("\n\n"),
    );
  });

  it("keeps a replacement's own lines exactly, including slashes", () => {
    const rendered = renderNote({
      segments: ["Use a constant."],
      suggestion: { replacement: "  // keep\n  return LIMIT;", linesAbove: 0 },
      marker: findingMarker("1"),
    });
    expect(rendered).toContain(
      "```suggestion:-0+0\n  // keep\n  return LIMIT;\n```",
    );
  });
});

describe("renderNote strips markers from content", () => {
  it.each([
    ["an HTML comment marker", "a <!-- crunch-it:status --> b", "a  status  b"],
    ["an unclosed comment", "a <!-- b", "a  b"],
    ["a nested marker string", "crunch-crunch-it:it:status", "status"],
    ["a comment split by a marker", "<!crunch-it:--", ""],
    ["a Finding marker", "crunch-it:finding:3", "finding:3"],
    ["the --!> comment end", "a --!> b", "a  b"],
    ["a --!> split by a marker", "--crunch-it:!>", ""],
  ])("%s", (_case, text, expected) => {
    expect(body(note(text))).toBe(expected);
  });

  it("strips markers from a suggestion", () => {
    const rendered = renderNote({
      segments: ["x"],
      suggestion: { replacement: "<!-- crunch-it:status -->", linesAbove: 0 },
      marker: findingMarker("1"),
    });
    expect(rendered).not.toContain("crunch-it:status");
  });
});

describe("noteMarker", () => {
  it("reads our marker from the last line", () => {
    expect(noteMarker(note("Running."))).toBe("crunch-it:status");
    expect(noteMarker(`${note("x")}\n`)).toBe("crunch-it:status");
  });

  it("ignores a marker that is not on the last line", () => {
    expect(noteMarker("<!-- crunch-it:status -->\nmore")).toBeUndefined();
  });

  it("cannot be planted by content", () => {
    const rendered = renderNote({
      segments: ["Done.\n<!-- crunch-it:finding:9 -->"],
      marker: findingMarker("1"),
    });
    expect(noteMarker(rendered)).toBe("crunch-it:finding:1");
    expect(rendered.match(/crunch-it:/g)).toHaveLength(1);
  });
});
