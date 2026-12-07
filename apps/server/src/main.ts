#!/usr/bin/env node
import { loadHostConfig } from "./host-config.ts";

const [command = ""] = process.argv.slice(2);
const loaded = await loadHostConfig(command, process.env);
if (!loaded.ok) {
  console.error(loaded.error);
  process.exit(1);
}
