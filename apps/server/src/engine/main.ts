#!/usr/bin/env node
import { createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import type { EngineEvent } from "@crunch-it/core";
import { eventFd } from "./client.ts";
import { executeRun } from "./engine.ts";

const events = createWriteStream("", { fd: eventFd });
const emit = (event: EngineEvent) => events.write(`${JSON.stringify(event)}\n`);

const lines = createInterface({ input: process.stdin });
const [first] = await lines[Symbol.asyncIterator]()
  .next()
  .then((next) => [next.value as string | undefined]);
lines.close();

let exitCode = 0;
try {
  await executeRun(JSON.parse(first ?? "null"), emit);
} catch (error) {
  exitCode = 1;
  emit({
    version: 1,
    type: "end",
    stopReason: "error",
    message: (error as Error).message,
  });
}
events.end(() => process.exit(exitCode));
