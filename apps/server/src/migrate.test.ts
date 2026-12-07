import type { ChildProcess } from "node:child_process";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, startCli } from "./test-support/cli.ts";
import { createTestDatabase } from "./test-support/database.ts";

const running: ChildProcess[] = [];

afterEach(() => {
  for (const child of running.splice(0)) child.kill();
});

async function forgeInstanceColumns(databaseUrl: string) {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const rows = await sql<{ column_name: string }[]>`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'forge_instance'
      order by column_name`;
    return rows.map((row) => row.column_name);
  } finally {
    await sql.end();
  }
}

const expectedColumns = [
  "base_url",
  "created_at",
  "detected_at",
  "id",
  "kind",
  "metadata",
  "version",
];

describe("crunch-it migrate", () => {
  it("creates the forge_instance table", async () => {
    const databaseUrl = await createTestDatabase();
    const result = await runCli(["migrate"], { DATABASE_URL: databaseUrl });
    expect(result).toMatchObject({ code: 0 });
    expect(await forgeInstanceColumns(databaseUrl)).toEqual(expectedColumns);
  });

  it("applies the migrations once when two runs race", async () => {
    const databaseUrl = await createTestDatabase();
    const results = await Promise.all(
      Array.from({ length: 2 }, () =>
        runCli(["migrate"], { DATABASE_URL: databaseUrl }),
      ),
    );
    expect(results.map((result) => [result.code, result.stderr])).toEqual([
      [0, ""],
      [0, ""],
    ]);
    expect(await forgeInstanceColumns(databaseUrl)).toEqual(expectedColumns);
  });

  it("is a no-op on an up-to-date database", async () => {
    const databaseUrl = await createTestDatabase();
    await runCli(["migrate"], { DATABASE_URL: databaseUrl });
    const again = await runCli(["migrate"], { DATABASE_URL: databaseUrl });
    expect(again).toMatchObject({ code: 0, stderr: "" });
  });

  it("runs automatically when the role is all", async () => {
    const databaseUrl = await createTestDatabase();
    const child = startCli(["all"], {
      DATABASE_URL: databaseUrl,
      CRUNCH_IT_PORT: "0",
    });
    running.push(child);
    await new Promise<void>((resolve, reject) => {
      child.stdout?.on("data", (chunk) => {
        if (String(chunk).includes("listening on port")) resolve();
      });
      child.on("exit", (code) => reject(new Error(`exited ${code}`)));
    });
    expect(await forgeInstanceColumns(databaseUrl)).toEqual(expectedColumns);
  });

  it("does not run for other roles", async () => {
    const databaseUrl = await createTestDatabase();
    const child = startCli(["api"], {
      DATABASE_URL: databaseUrl,
      CRUNCH_IT_PORT: "0",
    });
    running.push(child);
    await new Promise<void>((resolve) => {
      child.stdout?.on("data", (chunk) => {
        if (String(chunk).includes("listening on port")) resolve();
      });
    });
    expect(await forgeInstanceColumns(databaseUrl)).toEqual([]);
  });
});
