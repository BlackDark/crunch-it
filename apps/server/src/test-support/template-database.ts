import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import type { TestProject } from "vitest/node";
import { migrateDatabase } from "../db/migrate.ts";

declare module "vitest" {
  export interface ProvidedContext {
    templateDatabase: string;
  }
}

const migrationsDir = fileURLToPath(new URL("../../drizzle", import.meta.url));
const templateLockId = 7_319_840_311_046_002n;

async function migrationsHash() {
  const hash = createHash("sha256");
  const entries = await readdir(migrationsDir, {
    recursive: true,
    withFileTypes: true,
  });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  for (const file of files) {
    hash.update(file);
    hash.update(await readFile(file));
  }
  return hash.digest("hex").slice(0, 16);
}

export function databaseUrl(adminUrl: string, name: string) {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * Migrates one template per migration set, so each test clones it instead of
 * running every migration. Worktrees share the Postgres container, hence the
 * lock and the content hash in the name.
 */
export async function ensureTemplateDatabase(adminUrl: string) {
  const name = `template_${await migrationsHash()}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    await admin`select pg_advisory_lock(${templateLockId})`;
    const [existing] = await admin`
      select 1 from pg_database where datname = ${name}`;
    if (existing) return name;
    const building = `${name}_building`;
    await admin.unsafe(`drop database if exists ${building} with (force)`);
    await admin.unsafe(`create database ${building}`);
    const migrated = await migrateDatabase(databaseUrl(adminUrl, building));
    if (!migrated.ok) throw new Error(migrated.error);
    await admin.unsafe(`alter database ${building} rename to ${name}`);
    return name;
  } finally {
    await admin.end();
  }
}

export default async function setup(project: TestProject) {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) return;
  project.provide("templateDatabase", await ensureTemplateDatabase(adminUrl));
}
