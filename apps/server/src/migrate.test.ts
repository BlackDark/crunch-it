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

  it("marks fallback calls and fills Change Request titles from the newest stored event that has one", async () => {
    const databaseUrl = await createTestDatabase();
    await migrateUpTo(databaseUrl, "0020_paused_by");
    const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    const mr = (title: string) => sql.json({ object_attributes: { title } });
    const note = (title: string) => sql.json({ merge_request: { title } });
    try {
      await sql`
        insert into forge_instance (kind, base_url) values ('gitlab', 'https://g');
        insert into forge_credential (forge_instance_id, name, secret_ref)
          values (1, 'bot', 'BOT_TOKEN');
        insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
          values (1, 1, 7, 'acme/app', false);
        insert into change_request (project_id, iid) values (1, 1), (1, 2), (1, 3);
        insert into run (change_request_id, kind, not_before, max_wait_at, project_path)
          values (1, 'review', now(), now(), 'acme/app');
        insert into model_call (run_id, role, model, input_tokens, output_tokens, cached_tokens, cache_write_tokens)
          values (1, 'review', 'm', 1, 1, 0, 0), (1, 'fallback', 'f', 1, 1, 0, 0)`.simple();
      await sql`
        insert into event (project_id, change_request_id, kind, payload, delivery_id) values
          (1, 1, 'merge_request', ${mr("Old title")}, 'a'),
          (1, 1, 'note', ${note("New title")}, 'b'),
          (1, 1, 'note', ${sql.json({ merge_request: {} })}, 'c'),
          (1, 2, 'merge_request', ${mr("Only one")}, 'd')`;

      expect(await migrateDatabase(databaseUrl)).toEqual({
        ok: true,
        value: undefined,
      });

      expect(
        await sql`select role, fallback from model_call order by id`,
      ).toEqual([
        { role: "review", fallback: false },
        { role: "fallback", fallback: true },
      ]);
      expect(
        await sql`select iid::int, title from change_request order by iid`,
      ).toEqual([
        { iid: 1, title: "New title" },
        { iid: 2, title: "Only one" },
        { iid: 3, title: null },
      ]);
    } finally {
      await sql.end();
    }
  });

  it("fills Change Request authors from the newest event the author sent", async () => {
    const databaseUrl = await createTestDatabase();
    await migrateUpTo(databaseUrl, "0021_purpose_and_title");
    const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    const by = (id: number, username: string) => ({ id, username });
    const mr = (user: object, authorId: number) =>
      sql.json({ user, object_attributes: { author_id: authorId } });
    const note = (user: object, authorId: number) =>
      sql.json({ user, merge_request: { author_id: authorId } });
    try {
      await sql`
        insert into forge_instance (kind, base_url) values ('gitlab', 'https://g');
        insert into forge_credential (forge_instance_id, name, secret_ref)
          values (1, 'bot', 'BOT_TOKEN');
        insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
          values (1, 1, 7, 'acme/app', false);
        insert into change_request (project_id, iid) values (1, 1), (1, 2), (1, 3)`.simple();
      await sql`
        insert into event (project_id, change_request_id, kind, payload, delivery_id) values
          (1, 1, 'merge_request', ${mr(by(5, "old-name"), 5)}, 'a'),
          (1, 1, 'note', ${note(by(5, "ada"), 5)}, 'b'),
          (1, 1, 'note', ${note(by(6, "reviewer"), 5)}, 'c'),
          (1, 2, 'merge_request', ${mr(by(6, "reviewer"), 5)}, 'd'),
          (1, 3, 'merge_request', ${mr(by(8, "renovate-bot"), 8)}, 'e')`;

      expect(await migrateDatabase(databaseUrl)).toEqual({
        ok: true,
        value: undefined,
      });

      expect(
        await sql`select iid::int, author_username as author from change_request order by iid`,
      ).toEqual([
        { iid: 1, author: "ada" },
        { iid: 2, author: null },
        { iid: 3, author: "renovate-bot" },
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
