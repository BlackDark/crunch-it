import { deriveSigningToken } from "@crunch-it/core";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { runCli } from "../test-support/cli.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";

const masterSecret = "a-master-secret-of-at-least-32-chars";

async function webhookCli(args: string[]) {
  const databaseUrl = await createMigratedTestDatabase();
  return runCli(["webhook", ...args], {
    DATABASE_URL: databaseUrl,
    CRUNCH_IT_WEBHOOK_SECRET: masterSecret,
  });
}

describe("crunch-it webhook", () => {
  it("token prints the hook URL, the signing token and the GitLab settings", async () => {
    const databaseUrl = await createMigratedTestDatabase();
    const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    onTestFinished(() => sql.end());
    const { forgeInstanceId, projectId } = await seedProject(sql, {});

    const result = await runCli(["webhook", "token", "acme/app"], {
      DATABASE_URL: databaseUrl,
      CRUNCH_IT_WEBHOOK_SECRET: masterSecret,
      CRUNCH_IT_PUBLIC_URL: "https://crunch.example.com/",
    });

    const token = deriveSigningToken(
      { secret: masterSecret, version: 1 },
      { forgeInstanceId, projectId },
    );
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout.split("\n").slice(0, 2)).toEqual([
      `URL: https://crunch.example.com/webhooks/${projectId}`,
      `Signing token: ${token}`,
    ]);
    expect(result.stdout).toContain("Signing token, not Secret token");
    expect(result.stdout).toContain("Merge request events and Comments");
  });

  it("token prints a group webhook's URL and token, and sends a covered Project to its group", async () => {
    const databaseUrl = await createMigratedTestDatabase();
    const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    onTestFinished(() => sql.end());
    const { forgeInstanceId, groupId } = await seedProject(sql, { group: {} });
    const env = {
      DATABASE_URL: databaseUrl,
      CRUNCH_IT_WEBHOOK_SECRET: masterSecret,
      CRUNCH_IT_PUBLIC_URL: "https://crunch.example.com",
    };

    const group = await runCli(["webhook", "token", "acme"], env);
    const covered = await runCli(["webhook", "token", "acme/app"], env);
    const synced = await runCli(["webhook", "sync"], env);

    const token = deriveSigningToken(
      { secret: masterSecret, version: 1 },
      { forgeInstanceId, groupId: groupId ?? 0 },
    );
    expect(group).toMatchObject({ code: 0, stderr: "" });
    expect(group.stdout.split("\n").slice(0, 2)).toEqual([
      `URL: https://crunch.example.com/webhooks/groups/${groupId}`,
      `Signing token: ${token}`,
    ]);
    expect(group.stdout).toContain("as an Owner");
    expect(covered).toMatchObject({ code: 1, stdout: "" });
    expect(covered.stderr).toContain("crunch-it webhook token acme");
    expect(synced).toMatchObject({
      code: 0,
      stdout: "acme (group webhook): key version 1\n",
    });
  });

  it("token fails for a project that is not onboarded", async () => {
    const result = await webhookCli(["token", "nobody/nothing"]);
    expect(result).toMatchObject({
      code: 1,
      stdout: "",
      stderr: "unknown project or group nobody/nothing\n",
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
