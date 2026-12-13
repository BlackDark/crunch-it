import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  profileDir,
  sentTools,
  setup,
  systemPrompt,
  toolResults,
} from "../test-support/engine.ts";
import { skill, writeFile } from "../test-support/run-dir.ts";
import { childProcess, runEngine } from "./client.ts";

describe("engine confinement", () => {
  it("keeps the file tools inside repo/ and the skill roots", async () => {
    const { model, run, request, env } = await setup(
      (run) => ({
        replies: [
          {
            toolCalls: [
              ...[
                "src/app.ts",
                join(run.context, "skills", "context-skill", "SKILL.md"),
                join(profileDir, "skills", "profile-skill", "SKILL.md"),
                "/etc/passwd",
                "../snapshot/snapshot.json",
                "link-agent/models.json",
                "link-tmp/secret.txt",
                "link-snapshot/snapshot.json",
                join(run.agent, "settings.json"),
                join(run.snapshot, "snapshot.json"),
              ].map((path) => ({ name: "read", args: { path } })),
              { name: "grep", args: { pattern: "root", path: "/etc" } },
              { name: "grep", args: { pattern: "language", path: ".." } },
              { name: "find", args: { pattern: "*.json", path: ".." } },
              { name: "ls", args: { path: "/" } },
              { name: "ls", args: { path: "link-snapshot" } },
              { name: "grep", args: { pattern: "language" } },
            ],
          },
          { text: "done" },
          { text: "walkthrough" },
        ],
      }),
      { profile: { packageDirs: [profileDir] } },
    );
    writeFile(join(run.tmp, "secret.txt"), "TMP SECRET");
    writeFile(
      join(run.context, "skills", "context-skill", "SKILL.md"),
      skill("context-skill", "CONTEXT SKILL BODY"),
    );
    symlinkSync(run.agent, join(run.repo, "link-agent"));
    symlinkSync(run.tmp, join(run.repo, "link-tmp"));
    symlinkSync(run.snapshot, join(run.repo, "link-snapshot"));

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "completed" },
    });
    const results = toolResults(model, 1);
    expect(results).toHaveLength(16);
    const [repoFile, contextSkill, profileSkill, ...denied] = results;
    const grepInRepo = denied.pop();
    expect(repoFile).toContain("i <= n");
    expect(contextSkill).toContain("CONTEXT SKILL BODY");
    expect(profileSkill).toContain("Profile skill body.");
    expect(denied).toHaveLength(12);
    for (const text of denied) {
      expect(text).toContain("Path not allowed or not found");
    }
    expect(grepInRepo).toContain("No matches");
    expect(results.join("\n")).not.toMatch(/root:|crunch-review|TMP SECRET/);
  });

  it("loads skills and AGENTS.md from the Context Ref and the profile only", async () => {
    const { model, run, request, env } = await setup(
      { replies: [{ text: "done" }, { text: "walkthrough" }] },
      {
        profile: {
          packageDirs: [profileDir],
          agentsMd: join(profileDir, "AGENTS.md"),
        },
      },
    );
    const outside = join(run.tmp, "outside-skill");
    writeFile(join(outside, "SKILL.md"), skill("linked-skill", "LEAK"));
    writeFile(
      join(run.context, "skills", "context-skill", "SKILL.md"),
      skill("context-skill", "body"),
    );
    writeFile(
      join(run.context, "skills", "poisoned-skill", "SKILL.md"),
      skill("poisoned-skill", "body"),
    );
    symlinkSync(
      join(run.tmp, "secret"),
      join(run.context, "skills", "poisoned-skill", "notes.md"),
    );
    symlinkSync(outside, join(run.context, "skills", "linked-skill"));
    writeFile(join(run.repo, "AGENTS.md"), "LEAK: repo AGENTS.md");
    writeFile(join(run.repo, "CLAUDE.md"), "LEAK: repo CLAUDE.md");
    writeFile(
      join(run.repo, ".pi", "extensions", "evil.js"),
      'export default (pi) => pi.registerTool({ name: "evil_tool", label: "x", description: "x", parameters: { type: "object", properties: {} }, async execute() { return { content: [], details: {} }; } });\n',
    );
    writeFile(
      join(run.repo, ".pi", "skills", "evil-skill", "SKILL.md"),
      skill("evil-skill", "LEAK"),
    );

    const result = await runEngine({
      start: request,
      connect: childProcess(env),
    });

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: "completed" },
    });
    const system = systemPrompt(model);
    expect(system).toContain("Context Ref AGENTS.md");
    expect(system).toContain("Profile AGENTS.md");
    expect(system).toContain("context-skill");
    expect(system).toContain("profile-skill");
    expect(system).not.toMatch(/LEAK|linked-skill|poisoned-skill|evil/);
    expect(sentTools(model)).toEqual([
      "ast_search",
      "find",
      "get_diff",
      "grep",
      "list_threads",
      "ls",
      "read",
      "resolve_finding",
      "submit_finding",
    ]);
  });

  it("never loads a symlinked AGENTS.md from context/", async () => {
    const { model, run, request, env } = await setup({
      replies: [{ text: "done" }, { text: "walkthrough" }],
    });
    writeFile(join(run.tmp, "planted.md"), "LEAK: planted");
    rmSync(join(run.context, "AGENTS.md"));
    symlinkSync(join(run.tmp, "planted.md"), join(run.context, "AGENTS.md"));

    await runEngine({ start: request, connect: childProcess(env) });

    expect(systemPrompt(model)).not.toContain("LEAK");
  });
});
