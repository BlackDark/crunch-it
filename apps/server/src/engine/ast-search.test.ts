import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { createConfinedTools } from "./confined-tools.ts";

describe("ast_search", () => {
  it("finds structural matches and respects repo confinement including symlinks", async () => {
    const root = mkdtempSync(join(tmpdir(), "crunch-it-ast-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const repo = join(root, "repo");
    const outside = join(root, "outside");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(repo, { recursive: true });
    mkdirSync(outside, { recursive: true });

    writeFileSync(
      join(repo, "app.ts"),
      "export function add(a: number, b: number) {\n  return a + b;\n}\n",
    );
    writeFileSync(
      join(outside, "secret.ts"),
      "export function leak() {\n  return 42;\n}\n",
    );
    symlinkSync(outside, join(repo, "linked-outside"));
    symlinkSync(join(outside, "secret.ts"), join(repo, "leak.ts"));

    const tools = await createConfinedTools(repo, []);
    const ast = tools.find((t) => t.name === "ast_search");
    expect(ast).toBeDefined();
    if (!ast) return;

    const ok = await ast.execute(
      "1",
      { pattern: "return $A", language: "ts" },
      undefined,
      undefined,
      {} as never,
    );
    const text = (ok.content[0] as { text: string }).text;
    expect(text).toContain("app.ts:2: return a + b;");
    expect(text).not.toContain("secret.ts");
    expect(text).not.toContain("leak.ts");
    expect(text).not.toContain("42");

    await expect(
      ast.execute(
        "1b",
        { pattern: "return $A", language: "css", path: "app.ts" },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow("is not a css file");

    await expect(
      ast.execute(
        "2",
        { pattern: "return $A", language: "ts", path: "../outside" },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow("Path not allowed or not found");

    await expect(
      ast.execute(
        "3",
        { pattern: "return $A", language: "ts", path: "/etc" },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow("Path not allowed or not found");

    await expect(
      ast.execute(
        "4",
        { pattern: "return $A", language: "ts", path: "linked-outside" },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow("Path not allowed or not found");
  });
});
