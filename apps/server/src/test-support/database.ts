import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { inject, onTestFinished } from "vitest";
import { databaseUrl } from "./template-database.ts";

function adminUrl() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url)
    throw new Error(
      "TEST_DATABASE_URL is not set; run tests through `mise run check`",
    );
  return url;
}

async function createDatabase(template: string | undefined) {
  const name = `test_${Date.now()}_${randomBytes(6).toString("hex")}`;
  const admin = postgres(adminUrl(), { max: 1, onnotice: () => {} });
  await admin.unsafe(
    template
      ? `create database ${name} template ${template}`
      : `create database ${name}`,
  );
  await admin.end();
  try {
    onTestFinished(async () => {
      const dropper = postgres(adminUrl(), { max: 1, onnotice: () => {} });
      await dropper.unsafe(`drop database if exists ${name} with (force)`);
      await dropper.end();
    });
  } catch {
    // outside a test: the stale sweep removes it
  }
  return databaseUrl(adminUrl(), name);
}

/** An empty database, for tests of migrating itself. */
export function createTestDatabase() {
  return createDatabase(undefined);
}

/** A database with every migration applied, cloned from the template. */
export function createMigratedTestDatabase() {
  return createDatabase(inject("templateDatabase"));
}
