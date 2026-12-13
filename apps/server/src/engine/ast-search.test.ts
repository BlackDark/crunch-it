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

    // Language dispatch (js, tsx, html, css), maxResults truncation, and .git rejection.
    writeFileSync(
      join(repo, "mod.js"),
      "const a = foo(1);\nconst b = foo(2);\n",
    );
    writeFileSync(join(repo, "view.tsx"), "export const C = () => <div />;\n");
    writeFileSync(join(repo, "index.html"), "<main><span>hi</span></main>\n");
    writeFileSync(join(repo, "style.css"), ".btn { color: red; }\n");
    mkdirSync(join(repo, ".git"), { recursive: true });
    writeFileSync(join(repo, ".git", "hook.ts"), "return 99;\n");

    const jsRes = await ast.execute(
      "5",
      { pattern: "foo($X)", language: "js", maxResults: 1 },
      undefined,
      undefined,
      {} as never,
    );
    const jsText = (jsRes.content[0] as { text: string }).text;
    expect(jsText).toContain("mod.js:1: foo(1)");
    expect(jsText).toContain("truncated");

    const tsxRes = await ast.execute(
      "6",
      { pattern: "<div />", language: "tsx" },
      undefined,
      undefined,
      {} as never,
    );
    expect((tsxRes.content[0] as { text: string }).text).toContain(
      "view.tsx:1",
    );

    const htmlRes = await ast.execute(
      "7",
      { pattern: "<span>$X</span>", language: "html" },
      undefined,
      undefined,
      {} as never,
    );
    expect((htmlRes.content[0] as { text: string }).text).toContain(
      "index.html:1",
    );

    const cssRes = await ast.execute(
      "8",
      { pattern: ".btn { color: $V; }", language: "css" },
      undefined,
      undefined,
      {} as never,
    );
    expect((cssRes.content[0] as { text: string }).text).toContain(
      "style.css:1",
    );

    await expect(
      ast.execute(
        "9",
        { pattern: "return $A", language: "ts", path: ".git/hook.ts" },
        undefined,
        undefined,
        {} as never,
      ),
    ).rejects.toThrow("Path not allowed or not found");

    await expect(
      ast.execute(
        "10",
        { pattern: "return $A", language: "ts" },
        AbortSignal.abort(),
        undefined,
        {} as never,
      ),
    ).rejects.toThrow();
  });
});
