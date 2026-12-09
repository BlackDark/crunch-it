#!/usr/bin/env bun
import { connect } from "./db/client.ts";
import { migrateDatabase } from "./db/migrate.ts";
import { loadHostConfig } from "./host-config.ts";
import { runLearningsCommand } from "./learnings/learnings-command.ts";
import { runWebhookCommand } from "./onboarding/webhook-command.ts";
import { runProfileCommand } from "./profile/profile-command.ts";
import { startRole, stopOnSignals } from "./roles.ts";
import { runUsageCommand } from "./usage/usage-command.ts";

function fail(error: string): never {
  console.error(error);
  process.exit(1);
}

const stops: (() => Promise<void>)[] = [];
stopOnSignals(stops);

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

const commands = {
  webhook: runWebhookCommand,
  profile: runProfileCommand,
  usage: runUsageCommand,
  learnings: runLearningsCommand,
};

const isDatabaseCommand = (command: string): command is keyof typeof commands =>
  Object.hasOwn(commands, command);

if (isDatabaseCommand(config.command)) {
  const sql = await connect(config.databaseUrl ?? "", 1);
  if (!sql.ok) fail(sql.error);
  const run = commands[config.command];
  const result = await run({ sql: sql.value, config, env: process.env }, args);
  await sql.value.end();
  if (!result.ok) fail(result.error);
  if (result.value) console.log(result.value);
} else if (config.command !== "migrate") {
  const started = await startRole(config.command, config);
  if (!started.ok) fail(started.error);
  stops.push(() => started.value.stop());
}
