import { describe, expect, it } from "vitest";
import { branchRef } from "./index.ts";

describe("branchRef", () => {
  it.each([
    ["main", "refs/heads/main"],
    ["feature/login-form", "refs/heads/feature/login-form"],
    ["release-1.2", "refs/heads/release-1.2"],
    ["user@example", "refs/heads/user@example"],
  ])("expands %s to %s", (name, ref) => {
    expect(branchRef(name)).toEqual({ ok: true, value: ref });
  });

  it.each([
    "",
    "--upload-pack=x",
    "-x",
    "refs/merge-requests/1/head",
    "refs/heads/main",
    "HEAD",
    "@",
    "a..b",
    ".hidden",
    "dir/.hidden",
    "branch.lock",
    "dir/branch.lock/x",
    "trailing.",
    "/leading",
    "trailing/",
    "double//slash",
    "has space",
    "tab\there",
    "ctrl\u0001",
    "del\u007f",
    "tilde~1",
    "caret^",
    "colon:x",
    "question?",
    "star*",
    "bracket[",
    "back\\slash",
    "at@{brace",
  ])("rejects %j", (name) => {
    expect(branchRef(name).ok).toBe(false);
  });
});
