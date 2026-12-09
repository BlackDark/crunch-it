import { defaultLearningCaps } from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import { seedRuns } from "../test-support/run-seed.ts";
import { resetLearnings } from "./learning-store.ts";
import { runLearningsCommand } from "./learnings-command.ts";

async function setup() {
  const { sql } = await seedRuns([
    { path: "platform/api" },
    { path: "platform/web", forge: "https://b.test" },
  ]);
  const run = async (...args: string[]) => {
    const result = await runLearningsCommand(
      { sql, config: { learningCaps: defaultLearningCaps } },
      args,
    );
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  const refused = async (...args: string[]) => {
    const result = await runLearningsCommand(
      { sql, config: { learningCaps: defaultLearningCaps } },
      args,
    );
    return result.ok ? undefined : result.error;
  };
  return { sql, run, refused };
}

const idIn = (text: string) => Number(/#(\d+)/.exec(text)?.[1]);

describe("crunch-it learnings", () => {
  it("adds active Learnings to a Project and a group, and lists what reaches the Project", async () => {
    const { run } = await setup();

    const own = idIn(
      await run("add", "--project", "platform/api", "Prefer `const`."),
    );
    const group = idIn(
      await run(
        "add",
        "--group",
        "platform",
        "--forge",
        "https://a.test/",
        "Raw SQL is fine in `migrations/`.",
      ),
    );

    expect(await run("list", "--project", "platform/api")).toBe(
      [
        `#${group} active group platform: Raw SQL is fine in \`migrations/\`.`,
        `#${own} active project platform/api: Prefer \`const\`.`,
      ].join("\n"),
    );
    expect(
      await run("list", "--group", "platform", "--forge", "https://a.test"),
    ).toBe(
      `#${group} active group platform: Raw SQL is fine in \`migrations/\`.`,
    );
    expect(
      JSON.parse(await run("export", "--project", "platform/api")),
    ).toEqual([
      expect.objectContaining({
        id: own,
        state: "active",
        text: "Prefer `const`.",
      }),
    ]);
  });

  it("disables, enables and restores a reset", async () => {
    const { sql, run, refused } = await setup();
    const id = idIn(await run("add", "--project", "platform/api", "A rule."));
    const [project] = await sql<{ id: string }[]>`
      select id from project where path = 'platform/api'`;

    expect(await run("disable", String(id))).toBe(
      `Learning #${id} is disabled.`,
    );
    expect(await run("enable", `#${id}`)).toBe(`Learning #${id} is active.`);
    const { resetId } = await resetLearnings(sql, {
      forgeInstanceId: 1,
      projectId: Number(project?.id),
      projectPath: "platform/api",
    });
    expect(await run("restore", "--reset", String(resetId))).toBe(
      `Restored 1 Learning of reset ${resetId}.`,
    );
    expect(await refused("enable", "999")).toBe("unknown Learning #999");
  });

  it("needs --forge only when the path is on more than one Forge, and rejects bad usage", async () => {
    const { run, refused } = await setup();

    expect(await refused("list", "--group", "platform")).toContain(
      "more than one Forge (https://a.test, https://b.test); choose one with --forge",
    );
    expect(await run("list", "--project", "platform/web")).toBe(
      "No Learnings.",
    );
    for (const args of [
      [],
      ["list"],
      ["list", "--project", "a", "--group", "b"],
      ["list", "--project", "nowhere/app"],
      ["add", "--project", "platform/api"],
      ["disable", "x"],
      ["restore"],
      ["teach", "--project", "platform/api"],
    ])
      expect(await refused(...args)).toBeDefined();
  });
});
