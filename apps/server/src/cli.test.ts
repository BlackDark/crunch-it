import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "./test-support/cli.ts";

async function configFile(yaml: string) {
  const dir = await mkdtemp(join(tmpdir(), "crunch-it-config-"));
  const path = join(dir, "host.yml");
  await writeFile(path, yaml);
  return path;
}

describe("crunch-it start with invalid host config", () => {
  it("names the missing key", async () => {
    const result = await runCli(["api"], {});
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("databaseUrl: required for api");
  });

  it("names an invalid key from the config file", async () => {
    const path = await configFile("mode: staging\n");
    const result = await runCli(["runner"], { CRUNCH_IT_CONFIG: path });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("mode:");
  });

  it("lets the environment override the config file", async () => {
    const path = await configFile("databaseUrl: postgres://localhost/crunch\n");
    const result = await runCli(["runner"], {
      CRUNCH_IT_CONFIG: path,
      CRUNCH_IT_MODE: "development",
      CRUNCH_IT_PORT: "not-a-port",
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("port:");
    expect(result.stderr).not.toContain("databaseUrl");
  });

  it("rejects an unknown command", async () => {
    const result = await runCli(["serve"], {});
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("command:");
  });
});
