import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { startScript } from "../test-support/cli.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import {
  extensionPackage,
  startNpmRegistry,
} from "../test-support/npm-registry.ts";
import { runsAsRoot } from "../test-support/root.ts";
import { buildNext } from "./builder.ts";
import { createProfileStore, type ProfileStoreDeps } from "./profile-store.ts";
import { activateSpec, insertSpec } from "./spec-store.ts";

const limits = {
  maxTarballBytes: 200 * 1024 ** 2,
  maxUnpackedBytes: 500 * 1024 ** 2,
};

async function setup() {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
  onTestFinished(() => sql.end());
  const registry = await startNpmRegistry([
    extensionPackage("crunch-tools", "1.0.0", "fixture_tool"),
  ]);
  onTestFinished(registry.close);
  const build = async (spec: Parameters<typeof insertSpec>[1]) => {
    const row = await insertSpec(sql, spec, "op");
    const outcome = await buildNext({
      sql,
      owner: "builder",
      env: { PATH: process.env.PATH, npm_config_registry: registry.url },
      limits,
      keep: 10,
      leaseMs: 60_000,
    });
    if (outcome !== "built") throw new Error(`build ${outcome}`);
    return row.id;
  };
  const dir = mkdtempSync(join(tmpdir(), "profiles-"));
  const deps: ProfileStoreDeps = { sql, dir, limits };
  return { sql, databaseUrl, build, dir, deps };
}

const toolsSpec = {
  packages: ["npm:crunch-tools@1.0.0"],
  agentsMd: "Profile AGENTS.md",
  agentFiles: { "web-search.json": '{"githubClone":{"enabled":false}}' },
};

describe("worker profile store", { timeout: 30_000 }, () => {
  it("unpacks the active profile read-only and describes it for the engine", async () => {
    const { build, dir, deps } = await setup();
    const id = await build(toolsSpec);
    const store = createProfileStore(deps);

    const acquired = await store.acquire();

    expect(acquired.ok).toBe(true);
    if (!acquired.ok || !acquired.value) return;
    const profile = acquired.value;
    expect(profile.specId).toBe(id);
    expect(profile.start.packageDirs).toEqual([
      join(dir, String(id), "npm", "node_modules", "crunch-tools"),
    ]);
    expect(await readFile(profile.start.agentsMd ?? "", "utf8")).toBe(
      "Profile AGENTS.md",
    );
    expect(profile.start.agentFiles).toEqual([
      join(dir, String(id), "agent-files", "web-search.json"),
    ]);
    const packageDir = profile.start.packageDirs[0] ?? "";
    expect((await stat(packageDir)).mode & 0o777).toBe(0o550);
    expect((await stat(join(packageDir, "extension.js"))).mode & 0o777).toBe(
      0o440,
    );
    // Root writes past the bits; the checks above cover it there.
    if (!runsAsRoot) {
      await expect(
        writeFile(join(packageDir, "extension.js"), "tampered"),
      ).rejects.toMatchObject({ code: "EACCES" });
      await expect(
        writeFile(join(packageDir, "planted.js"), "planted"),
      ).rejects.toMatchObject({ code: "EACCES" });
    }
    profile.release();
  });

  it("is empty while no spec is active", async () => {
    const { deps } = await setup();
    expect(await createProfileStore(deps).acquire()).toEqual({
      ok: true,
      value: undefined,
    });
  });

  it("reports a profile directory it cannot write to", async () => {
    const { build, deps } = await setup();
    await build(toolsSpec);

    // Nobody, root included, can create a file in /proc; macOS has none to create.
    const acquired = await createProfileStore({
      ...deps,
      dir: "/proc",
    }).acquire();

    expect(acquired).toEqual({
      ok: false,
      error: expect.stringContaining("profile spec"),
    });
  });

  it("refuses a tarball with a corrupted chunk", async () => {
    const { sql, build, dir, deps } = await setup();
    const id = await build(toolsSpec);
    await sql`
      update profile_artifact_chunk
      set data = overlay(data placing '\\x00'::bytea from 100 for 1)
      where profile_spec_id = ${id} and chunk_index = 0`;

    const acquired = await createProfileStore(deps).acquire();

    expect(acquired).toMatchObject({ ok: false });
    if (!acquired.ok) expect(acquired.error).toContain("sha256");
    expect(await readdir(dir)).toEqual([]);
  });

  it("leaves no trusted profile when a worker is killed mid-unpack", async () => {
    const { build, dir, deps, databaseUrl } = await setup();
    const id = await build({
      packages: [],
      agentFiles: { "large.txt": randomBytes(8 * 1024 ** 2).toString("hex") },
    });
    const child = startScript(
      new URL("../test-support/profile-unpack.ts", import.meta.url).pathname,
      [dir],
      { DATABASE_URL: databaseUrl },
    );
    const exited = new Promise((resolve) => child.on("exit", resolve));
    await expect
      .poll(async () => (await readdir(dir)).length, { interval: 2 })
      .toBeGreaterThan(0);
    child.kill("SIGKILL");
    await exited;

    expect(await readdir(dir)).not.toContain(String(id));
    const store = createProfileStore(deps);
    const acquired = await store.acquire();
    expect(acquired.ok && acquired.value?.specId).toBe(id);
    const large = acquired.ok ? acquired.value?.start.agentFiles?.[0] : "";
    expect((await readFile(large ?? "", "utf8")).length).toBe(16 * 1024 ** 2);
    acquired.ok && acquired.value?.release();
    await store.sweep();
    expect(await readdir(dir)).toEqual([String(id)]);
  }, 30_000);

  it("keeps a profile in use and the active one when it sweeps", async () => {
    const { sql, build, dir, deps } = await setup();
    const old = await build({ packages: [], agentsMd: "old" });
    const unused = await build({ packages: [], agentsMd: "unused" });
    const current = await build({ packages: [], agentsMd: "current" });
    const store = createProfileStore(deps);
    const running = await store.acquire();
    await activateSpec(sql, unused);
    const once = await store.acquire();
    if (once.ok) once.value?.release();
    await activateSpec(sql, current);
    const next = await store.acquire();

    await store.sweep();

    expect((await readdir(dir)).sort()).toEqual(
      [String(old), String(current)].sort(),
    );
    expect(running.ok && running.value?.specId).toBe(old);
    expect(
      await readFile(
        running.ok ? (running.value?.start.agentsMd ?? "") : "",
        "utf8",
      ),
    ).toBe("old");
    if (running.ok) running.value?.release();
    if (next.ok) next.value?.release();
    await store.sweep();
    expect(await readdir(dir)).toEqual([String(current)]);
  });
});
