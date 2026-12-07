import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import type { EngineStart, Result } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import {
  agentFilesDir,
  type BuildLimits,
  manifestFile,
  type ProfileManifest,
  run,
} from "./build.ts";

export type ProfileStoreDeps = { sql: Sql; dir: string; limits: BuildLimits };

/** The active profile as unpacked for a Run; released when the Run ends. */
export type AcquiredProfile = {
  specId: number;
  start: EngineStart["profile"];
  release(): void;
};

type Artifact = {
  id: number;
  sha256: string;
  sizeBytes: number;
  unpackedBytes: number;
  chunkCount: number;
};

const staging = ".unpack-";

async function walk(path: string, visit: (path: string) => Promise<void>) {
  const info = await lstat(path);
  if (info.isDirectory())
    for (const entry of await readdir(path))
      await walk(join(path, entry), visit);
  if (!info.isSymbolicLink()) await visit(path);
}

/** No write bit anywhere, so a Run (and its runner user in the group) cannot change packages later Runs load. */
async function lockDown(root: string) {
  let total = 0;
  await walk(root, async (path) => {
    const info = await lstat(path);
    if (!info.isDirectory()) total += info.size;
    const executable = info.isDirectory() || (info.mode & 0o111) !== 0;
    await chmod(path, executable ? 0o550 : 0o440);
  });
  return total;
}

async function remove(path: string) {
  await walk(path, async (entry) => {
    if ((await lstat(entry)).isDirectory()) await chmod(entry, 0o700);
  }).catch(() => undefined);
  await rm(path, { recursive: true, force: true });
}

async function download(sql: Sql, artifact: Artifact, path: string) {
  const out = createWriteStream(path, { mode: 0o600 });
  const hash = createHash("sha256");
  let size = 0;
  try {
    for (let index = 0; index < artifact.chunkCount; index++) {
      const [chunk] = await sql<{ data: Buffer }[]>`
        select data from profile_artifact_chunk
        where profile_spec_id = ${artifact.id} and chunk_index = ${index}`;
      if (!chunk) throw new Error(`chunk ${index} is missing`);
      size += chunk.data.length;
      if (size > artifact.sizeBytes)
        throw new Error(`tarball is larger than ${artifact.sizeBytes} bytes`);
      hash.update(chunk.data);
      if (!out.write(chunk.data))
        await new Promise((resolve) => out.once("drain", resolve));
    }
  } finally {
    out.end();
    await finished(out);
  }
  const sha256 = hash.digest("hex");
  if (size !== artifact.sizeBytes || sha256 !== artifact.sha256)
    throw new Error(
      `tarball sha256 ${sha256} (${size} bytes) does not match the stored ${artifact.sha256} (${artifact.sizeBytes} bytes)`,
    );
}

async function unpack(
  deps: ProfileStoreDeps,
  artifact: Artifact,
  target: string,
) {
  const { maxTarballBytes, maxUnpackedBytes } = deps.limits;
  if (artifact.sizeBytes > maxTarballBytes)
    throw new Error(`tarball is over the limit of ${maxTarballBytes} bytes`);
  if (artifact.unpackedBytes > maxUnpackedBytes)
    throw new Error(`profile is over the limit of ${maxUnpackedBytes} bytes`);
  await mkdir(deps.dir, { recursive: true });
  const temp = join(deps.dir, `${staging}${randomUUID()}`);
  const tarball = `${temp}.tgz`;
  try {
    await download(deps.sql, artifact, tarball);
    await mkdir(temp);
    const extracted = await run("tar", ["-xzf", tarball, "-C", temp], {
      env: { PATH: process.env.PATH },
    });
    if (extracted.code !== 0)
      throw new Error(`tar failed: ${extracted.stderr.trim()}`);
    const unpacked = await lockDown(temp);
    if (unpacked > maxUnpackedBytes)
      throw new Error(`profile is over the limit of ${maxUnpackedBytes} bytes`);
    await rename(temp, target).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
    });
  } finally {
    await rm(tarball, { force: true });
    await remove(temp);
  }
}

function describe(root: string, manifest: ProfileManifest) {
  return {
    packageDirs: manifest.packageDirs.map((dir) => join(root, dir)),
    ...(manifest.agentsMd !== undefined && {
      agentsMd: join(root, manifest.agentsMd),
    }),
    agentFiles: manifest.agentFiles.map((name) =>
      join(root, agentFilesDir, name),
    ),
  };
}

const readManifest = async (root: string) =>
  JSON.parse(
    await readFile(join(root, manifestFile), "utf8"),
  ) as ProfileManifest;

/**
 * Downloads the active profile before the first Run on it, checks its sha256
 * and sizes, and unpacks it under a temporary name that is renamed into place
 * only when complete, so a killed worker never leaves a profile Runs trust.
 */
export function createProfileStore(deps: ProfileStoreDeps) {
  const users = new Map<number, number>();
  const unpacking = new Map<number, Promise<void>>();

  const ensure = async (artifact: Artifact) => {
    const root = join(deps.dir, String(artifact.id));
    const present = await lstat(join(root, manifestFile)).catch(
      () => undefined,
    );
    if (present) return root;
    const pending =
      unpacking.get(artifact.id) ??
      unpack(deps, artifact, root).finally(() => unpacking.delete(artifact.id));
    unpacking.set(artifact.id, pending);
    await pending;
    return root;
  };

  return {
    async acquire(): Promise<Result<AcquiredProfile | undefined>> {
      const [artifact] = await deps.sql<Artifact[]>`
        select s.id::int, a.sha256, a.size_bytes::float8 as "sizeBytes",
          a.unpacked_bytes::float8 as "unpackedBytes", a.chunk_count as "chunkCount"
        from profile_spec s join profile_artifact a on a.profile_spec_id = s.id
        where s.active`;
      if (!artifact) return { ok: true, value: undefined };
      users.set(artifact.id, (users.get(artifact.id) ?? 0) + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        users.set(artifact.id, (users.get(artifact.id) ?? 1) - 1);
      };
      try {
        const root = await ensure(artifact);
        return {
          ok: true,
          value: {
            specId: artifact.id,
            start: describe(root, await readManifest(root)),
            release,
          },
        };
      } catch (error) {
        release();
        return {
          ok: false,
          error: `profile spec ${artifact.id}: ${(error as Error).message}`,
        };
      }
    },

    /** Removes unpacked profiles that are neither active nor used by a Run, and leftovers of killed unpacks. */
    async sweep() {
      const [active] = await deps.sql<{ id: number }[]>`
        select id::int from profile_spec where active`;
      const names = await readdir(deps.dir).catch(() => []);
      for (const name of names) {
        const id = Number(name);
        const keep = name.startsWith(staging)
          ? unpacking.size > 0
          : id === active?.id || (users.get(id) ?? 0) > 0 || unpacking.has(id);
        if (!keep) await remove(join(deps.dir, name));
      }
    },
  };
}

export type ProfileStore = ReturnType<typeof createProfileStore>;
