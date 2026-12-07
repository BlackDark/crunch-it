import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, startCli } from "./test-support/cli.ts";
import { createTestDatabase } from "./test-support/database.ts";

const running: ChildProcess[] = [];

afterEach(() => {
  for (const child of running.splice(0)) child.kill();
});

function listeningPort(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/listening on port (\d+)/);
      if (match?.[1]) resolve(Number(match[1]));
    });
    child.stderr?.on("data", (chunk) => {
      output += chunk;
    });
    child.on("exit", (code) => reject(new Error(`exited ${code}: ${output}`)));
  });
}

async function startRole(role: string, env: Record<string, string>) {
  const child = startCli([role], { CRUNCH_IT_PORT: "0", ...env });
  running.push(child);
  const port = await listeningPort(child);
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  return { status: response.status, body: await response.json() };
}

describe("role health endpoint", () => {
  it("runner starts without any database setting", async () => {
    expect(await startRole("runner", {})).toEqual({
      status: 200,
      body: { status: "ok", role: "runner" },
    });
  });

  it.each(["api", "worker", "builder"])(
    "%s connects to Postgres",
    async (role) => {
      const databaseUrl = await createTestDatabase();
      expect(await startRole(role, { DATABASE_URL: databaseUrl })).toEqual({
        status: 200,
        body: { status: "ok", role, database: "ok" },
      });
    },
  );

  it("a database role fails at start when Postgres is unreachable", async () => {
    const result = await runCli(["api"], {
      DATABASE_URL: "postgres://crunch:crunch@127.0.0.1:1/crunch",
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("cannot connect to Postgres");
  });
});
