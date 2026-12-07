#!/usr/bin/env node
import { connect } from "./db/client.ts";
import { migrateDatabase } from "./db/migrate.ts";
import { loadHostConfig } from "./host-config.ts";
import { runWebhookCommand } from "./onboarding/webhook-command.ts";
import { startRole } from "./roles.ts";

function fail(error: string): never {
  console.error(error);
  process.exit(1);
}

// Node as PID 1 in a container has no default SIGTERM handler.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => process.exit(0));
}

const [command = "", ...args] = process.argv.slice(2);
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

if (config.command === "webhook") {
  const sql = await connect(config.databaseUrl ?? "", 1);
  if (!sql.ok) fail(sql.error);
  const result = await runWebhookCommand(
    { sql: sql.value, config, env: process.env },
    args,
  );
  await sql.value.end();
  if (!result.ok) fail(result.error);
  if (result.value) console.log(result.value);
} else if (config.command !== "migrate") {
  const started = await startRole(config.command, config);
  if (!started.ok) fail(started.error);
}
