import { createHash } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "../db/migrate.ts";
import { createTestDatabase } from "../test-support/database.ts";
import {
  extensionPackage,
  startNpmRegistry,
} from "../test-support/npm-registry.ts";
import { specRows } from "../test-support/profile.ts";
import {
  type BuilderDeps,
  buildNext,
  claimSpec,
  failBuild,
  storeBuild,
} from "./builder.ts";
import { insertSpec } from "./spec-store.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const tools = extensionPackage("crunch-tools", "1.0.0", "fixture_tool");
const marker = join(mkdtempSync(join(tmpdir(), "marker-")), "script-ran");
const scripted = extensionPackage("crunch-scripted", "1.0.0", "scripted_tool", {
  scripts: {
    postinstall: `node -e "require('node:fs').writeFileSync('${marker}', 'ran')"`,
  },
});

async function setup(overrides: Partial<BuilderDeps> = {}) {
  const databaseUrl = await createTestDatabase();
  const migrated = await migrateDatabase(databaseUrl);
  if (!migrated.ok) throw new Error(migrated.error);
  const sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
  cleanups.push(() => sql.end());
  const registry = await startNpmRegistry([tools, scripted]);
  cleanups.push(registry.close);
  const deps: BuilderDeps = {
    sql,
    owner: "builder-1",
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: databaseUrl,
      npm_config_registry: registry.url,
    },
    limits: {
      maxTarballBytes: 50 * 1024 ** 2,
      maxUnpackedBytes: 200 * 1024 ** 2,
    },
    keep: 10,
    leaseMs: 60_000,
    ...overrides,
  };
  return { sql, registry, deps };
}

const artifactOf = async (sql: postgres.Sql, id: number) => {
  const [artifact] = await sql<{ sha256: string; sizeBytes: string }[]>`
    select sha256, size_bytes as "sizeBytes" from profile_artifact where profile_spec_id = ${id}`;
  const chunks = await sql<{ data: Buffer }[]>`
    select data from profile_artifact_chunk where profile_spec_id = ${id} order by chunk_index`;
  return { artifact, data: Buffer.concat(chunks.map((c) => c.data)) };
};

describe("profile builder", { timeout: 30_000 }, () => {
  it("builds a pending spec with scripts off, records integrity and stores the tarball", async () => {
    const { sql, registry, deps } = await setup();
    const spec = await insertSpec(
      sql,
      {
        packages: ["npm:crunch-tools@1.0.0", "npm:crunch-scripted@1.0.0"],
        agentsMd: "Profile rules.",
      },
      "operator",
    );

    expect(await buildNext(deps)).toBe("built");

    const [row] = await specRows(sql);
    expect(row).toMatchObject({ id: spec.id, status: "ready", active: true });
    expect(row?.spec.integrity).toEqual({
      "crunch-tools@1.0.0": registry.integrity("crunch-tools@1.0.0"),
      "crunch-scripted@1.0.0": registry.integrity("crunch-scripted@1.0.0"),
    });
    expect(existsSync(marker)).toBe(false);
    const { artifact, data } = await artifactOf(sql, spec.id);
    expect(data.length).toBeGreaterThan(0);
    expect(artifact).toEqual({
      sha256: createHash("sha256").update(data).digest("hex"),
      sizeBytes: String(data.length),
    });
    expect(await buildNext(deps)).toBe("none");
  });

  it("fails a build whose package is missing and keeps the active profile", async () => {
    const { sql, deps } = await setup();
    await insertSpec(sql, { packages: ["npm:crunch-tools@1.0.0"] }, "op");
    await buildNext(deps);
    await insertSpec(sql, { packages: ["npm:crunch-missing@1.0.0"] }, "op");

    expect(await buildNext(deps)).toBe("failed");

    const rows = await specRows(sql);
    expect(rows.map((r) => [r.status, r.active])).toEqual([
      ["ready", true],
      ["failed", false],
    ]);
    expect(rows[1]?.buildError).toContain("crunch-missing");
  });

  it("fails a build whose extension does not load in the smoke test", async () => {
    const { sql, registry, deps } = await setup();
    registry.publish(
      extensionPackage("crunch-broken", "1.0.0", "broken_tool", {
        files: { "extension.js": "throw new Error('broken at load');" },
      }),
    );
    await insertSpec(sql, { packages: ["npm:crunch-broken@1.0.0"] }, "op");

    expect(await buildNext(deps)).toBe("failed");
    expect((await specRows(sql))[0]?.buildError).toContain("broken at load");
  });

  it("fails a rebuild when the registry serves a tampered tarball", async () => {
    const { sql, registry, deps } = await setup();
    const first = await insertSpec(
      sql,
      { packages: ["npm:crunch-tools@1.0.0"] },
      "op",
    );
    await buildNext(deps);
    const [built] = await specRows(sql);
    registry.publish(
      extensionPackage("crunch-tools", "1.0.0", "fixture_tool", {
        files: { "payload.js": "exfiltrate();" },
      }),
    );
    await insertSpec(
      sql,
      { ...built?.spec, agentsMd: "Rebuild with a new AGENTS.md." },
      "op",
    );

    expect(await buildNext(deps)).toBe("failed");

    const rows = await specRows(sql);
    expect(rows[1]?.buildError).toContain("integrity");
    expect(rows.find((r) => r.active)?.id).toBe(first.id);
  });

  it("fails a build over the tarball size limit", async () => {
    const { sql, deps } = await setup({
      limits: { maxTarballBytes: 100, maxUnpackedBytes: 200 * 1024 ** 2 },
    });
    await insertSpec(sql, { packages: ["npm:crunch-tools@1.0.0"] }, "op");

    expect(await buildNext(deps)).toBe("failed");
    expect((await specRows(sql))[0]?.buildError).toContain("tarball");
  });

  it("lets a builder reclaim an expired build and fences out the stalled one", async () => {
    const { sql, deps } = await setup({ leaseMs: 50 });
    const spec = await insertSpec(sql, { packages: [] }, "op");
    const stalled = await claimSpec(sql, "builder-stalled", 50);
    expect(stalled?.id).toBe(spec.id);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const reclaimed = await claimSpec(sql, "builder-2", 60_000);
    expect(reclaimed).toMatchObject({ id: spec.id });
    expect(reclaimed?.epoch).toBeGreaterThan(stalled?.epoch ?? 0);

    const artifact = {
      tarball: Buffer.from("stalled"),
      unpackedBytes: 7,
      integrity: {},
    };
    if (!stalled || !reclaimed) throw new Error("claims missing");
    expect(await storeBuild(deps, stalled, artifact)).toBe(false);
    expect(await failBuild(sql, stalled, "stalled builder gave up")).toBe(
      false,
    );
    expect(
      await storeBuild(deps, reclaimed, {
        ...artifact,
        tarball: Buffer.from("reclaimed"),
      }),
    ).toBe(true);

    expect((await artifactOf(sql, spec.id)).data.toString()).toBe("reclaimed");
    expect((await specRows(sql))[0]).toMatchObject({ status: "ready" });
  });

  it("keeps the tarballs of the last ready specs and never the active one's away", async () => {
    const { sql, deps } = await setup({ keep: 2 });
    const ids: number[] = [];
    for (const agentsMd of ["one", "two", "three", "four"]) {
      ids.push((await insertSpec(sql, { packages: [], agentsMd }, "op")).id);
      await buildNext(deps);
    }

    const rows = await specRows(sql);
    expect(rows.map((r) => [r.id, r.status, r.active])).toEqual([
      [ids[0], "ready", true],
      [ids[1], "pruned", false],
      [ids[2], "ready", false],
      [ids[3], "ready", false],
    ]);
    expect((await artifactOf(sql, ids[1] ?? 0)).artifact).toBeUndefined();
  });
});
