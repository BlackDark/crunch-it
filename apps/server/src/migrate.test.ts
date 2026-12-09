import type { ChildProcess } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "./db/migrate.ts";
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

  it("backfills run.project_path from the project", async () => {
    const databaseUrl = await createTestDatabase();
    await migrateUpTo(databaseUrl, "0014_command_trigger");
    const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    try {
      await sql`
        insert into forge_instance (kind, base_url) values ('gitlab', 'https://g');
        insert into forge_credential (forge_instance_id, name, secret_ref)
          values (1, 'bot', 'BOT_TOKEN');
        insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
          values (1, 1, 7, 'platform/backend/api', false);
        insert into change_request (project_id, iid) values (1, 1);
        insert into run (change_request_id, kind, not_before, max_wait_at)
          values (1, 'review', now(), now())`.simple();

      expect(await migrateDatabase(databaseUrl)).toEqual({
        ok: true,
        value: undefined,
      });

      expect(await sql`select project_path from run`).toEqual([
        { project_path: "platform/backend/api" },
      ]);
    } finally {
      await sql.end();
    }
  });
});

const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

/** Applies the migrations up to and including `tag`, as an older release would. */
async function migrateUpTo(databaseUrl: string, tag: string) {
  const dir = await mkdtemp(join(tmpdir(), "crunch-it-migrations-"));
  try {
    await cp(migrationsFolder, dir, { recursive: true });
    const journalPath = join(dir, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8"));
    const last = journal.entries.findIndex(
      (entry: { tag: string }) => entry.tag === tag,
    );
    journal.entries = journal.entries.slice(0, last + 1);
    await writeFile(journalPath, JSON.stringify(journal));
    const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    await migrate(drizzle(sql), { migrationsFolder: dir });
    await sql.end();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
