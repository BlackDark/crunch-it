import { describe, expect, it } from "vitest";
import { migrateDatabase } from "../db/migrate.ts";
import { runCli } from "../test-support/cli.ts";
import { createTestDatabase } from "../test-support/database.ts";

async function webhookCli(args: string[]) {
  const databaseUrl = await createTestDatabase();
  const migrated = await migrateDatabase(databaseUrl);
  if (!migrated.ok) throw new Error(migrated.error);
  return runCli(["webhook", ...args], {
    DATABASE_URL: databaseUrl,
    CRUNCH_IT_WEBHOOK_SECRET: "a-master-secret-of-at-least-32-chars",
  });
}

describe("crunch-it webhook", () => {
  it("token fails for a project that is not onboarded", async () => {
    const result = await webhookCli(["token", "nobody/nothing"]);
    expect(result).toMatchObject({
      code: 1,
      stdout: "",
      stderr: "unknown project nobody/nothing\n",
    });
  });

  it.each([[[]], [["token"]], [["sync", "extra"]], [["delete"]]])(
    "prints usage for %j",
    async (args) => {
      const result = await webhookCli(args);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("usage: crunch-it webhook");
    },
  );

  it("requires the webhook master secret", async () => {
    const result = await runCli(["webhook", "sync"], {
      DATABASE_URL: "postgres://crunch:crunch@127.0.0.1:1/crunch",
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("webhookSecret: required for webhook");
  });
});
