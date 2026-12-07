#!/usr/bin/env node
import { migrateDatabase } from "./db/migrate.ts";
import { loadHostConfig } from "./host-config.ts";
import { startRole } from "./roles.ts";

function fail(error: string): never {
  console.error(error);
  process.exit(1);
}

// Node as PID 1 in a container has no default SIGTERM handler.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => process.exit(0));
}

const [command = ""] = process.argv.slice(2);
const loaded = await loadHostConfig(command, process.env);
if (!loaded.ok) fail(loaded.error);
const config = loaded.value;

if (
  (config.command === "migrate" || config.command === "all") &&
  config.databaseUrl !== undefined
) {
  const migrated = await migrateDatabase(config.databaseUrl);
  if (!migrated.ok) fail(migrated.error);
}

if (config.command !== "migrate") {
  const started = await startRole(config.command, config);
  if (!started.ok) fail(started.error);
}
