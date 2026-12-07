import { execFile } from "node:child_process";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { TestProject } from "vitest/node";

const run = promisify(execFile);

export const composeFile = "compose.isolation.yaml";

export function composeEnv(runs: string) {
  return { ...process.env, RUNS: runs, FS_GROUP: String(process.getgid?.()) };
}

async function compose(runs: string, ...args: string[]) {
  await run("docker", ["compose", "-f", composeFile, ...args], {
    env: composeEnv(runs),
    maxBuffer: 16 << 20,
  });
}

declare module "vitest" {
  export interface ProvidedContext {
    runs: string;
  }
}

export default async function setup(project: TestProject) {
  const runs = await realpath(
    await mkdtemp(join(tmpdir(), "crunch-it-isolation-")),
  );
  await chmod(runs, 0o2750);
  await compose(runs, "up", "--build", "--detach", "--wait");
  project.provide("runs", runs);
  return async () => {
    await compose(runs, "down", "--volumes", "--remove-orphans");
    await rm(runs, { recursive: true, force: true });
  };
}
