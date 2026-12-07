import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "../db/migrate.ts";
import { runCli } from "../test-support/cli.ts";
import { createTestDatabase } from "../test-support/database.ts";
import { markReady, specRows } from "../test-support/profile.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const sha = "0123456789abcdef0123456789abcdef01234567";

async function setup() {
  const databaseUrl = await createTestDatabase();
  const migrated = await migrateDatabase(databaseUrl);
  if (!migrated.ok) throw new Error(migrated.error);
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  cleanups.push(() => sql.end());
  const profile = (...args: string[]) =>
    runCli(["profile", ...args], {
      DATABASE_URL: databaseUrl,
      USER: "operator",
      npm_config_registry: "http://127.0.0.1:9/",
    });
  return { sql, profile };
}

describe("crunch-it profile", { timeout: 30_000 }, () => {
  it("add writes a pending spec on top of the host's seed, without npm", async () => {
    const { sql, profile } = await setup();

    const added = await profile("add", "npm:extra-tools@1.2.3");

    expect(added).toMatchObject({ code: 0, stderr: "" });
    expect(added.stdout).toContain("pending");
    expect(await specRows(sql)).toEqual([
      expect.objectContaining({
        status: "pending",
        active: false,
        author: "operator",
        spec: expect.objectContaining({
          packages: ["npm:pi-web-access@0.48.0", "npm:extra-tools@1.2.3"],
          agentFiles: {
            "web-search.json": '{"githubClone":{"enabled":false}}\n',
          },
        }),
      }),
    ]);
  });

  it("update replaces a pin, keeps pinned integrity and remove drops a package", async () => {
    const { sql, profile } = await setup();
    await profile("add", "npm:extra-tools@1.2.3", "--integrity", "sha512-AAA=");
    await profile("update", "npm:pi-web-access@0.49.0");
    await profile("remove", "extra-tools");

    const rows = await specRows(sql);
    expect(rows.map((row) => row.spec.packages)).toEqual([
      ["npm:pi-web-access@0.48.0", "npm:extra-tools@1.2.3"],
      ["npm:pi-web-access@0.49.0", "npm:extra-tools@1.2.3"],
      ["npm:pi-web-access@0.49.0"],
    ]);
    expect(rows[0]?.spec.integrity).toMatchObject({
      "extra-tools@1.2.3": "sha512-AAA=",
    });
    expect(rows[1]?.spec.integrity).toEqual({
      "extra-tools@1.2.3": "sha512-AAA=",
    });
    expect(rows[2]?.spec.integrity).toEqual({});
  });

  it("refuses a git tag and writes nothing", async () => {
    const { sql, profile } = await setup();

    const refused = await profile("add", "git:github.com/example/tools@v1.0.0");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("40-character commit sha");
    expect(await specRows(sql)).toEqual([]);
    expect(
      (await profile("add", `git:github.com/example/tools@${sha}`)).code,
    ).toBe(0);
  });

  it("activates only a ready spec and rolls back to the previous ready one", async () => {
    const { sql, profile } = await setup();
    await profile("add", "npm:one@1.0.0");
    await profile("add", "npm:two@1.0.0");
    await profile("add", "npm:three@1.0.0");
    const [first, second, third] = (await specRows(sql)).map((row) => row.id);

    const notReady = await profile("activate", String(first));
    expect(notReady.code).toBe(1);
    expect(notReady.stderr).toContain("pending");

    await markReady(sql, first);
    await markReady(sql, third);
    expect((await profile("activate", String(first))).code).toBe(0);
    expect((await profile("activate", String(third))).code).toBe(0);
    const active = async () =>
      (await specRows(sql)).filter((row) => row.active).map((row) => row.id);
    expect(await active()).toEqual([third]);

    const rolledBack = await profile("rollback");
    expect(rolledBack).toMatchObject({ code: 0 });
    expect(await active()).toEqual([first]);
    expect(second).toBeDefined();

    const shown = await profile("show");
    expect(shown.stdout).toContain(`"id": ${first}`);
    const listed = await profile("list");
    expect(listed.stdout.trim().split("\n")).toHaveLength(3);
    expect(listed.stdout).toMatch(new RegExp(`${first}\\s+ready\\s+active`));
  });

  it("rollback fails without an earlier ready spec", async () => {
    const { profile } = await setup();
    const result = await profile("rollback");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("no earlier ready");
  });

  it.each([[[]], [["add"]], [["purge"]]])(
    "prints usage for %j",
    async (args) => {
      const { profile } = await setup();
      const result = await profile(...args);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("usage: crunch-it profile");
    },
  );
});
