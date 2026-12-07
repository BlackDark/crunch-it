import { lstat, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export type SweepInput = {
  cacheDir: string;
  runDir: string;
  maxAgeMs: number;
  maxSizeBytes: number;
  activeRuns: ReadonlySet<string>;
  inUse: (projectId: number) => boolean;
  withLock: (projectId: number, work: () => Promise<void>) => Promise<void>;
};

export type SweepReport = { clones: number; runs: number };

type Clone = {
  projectId: number;
  path: string;
  staging: boolean;
  lastUsedMs: number;
  bytes: number;
};

const cloneName = /^project-(\d+)\.git(\.tmp)?$/;

async function entries(dir: string) {
  return readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

async function sizeOf(path: string): Promise<number> {
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isDirectory()) return info?.size ?? 0;
  const sizes = await Promise.all(
    (await entries(path)).map((name) => sizeOf(join(path, name))),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

async function listClones(cacheDir: string): Promise<Clone[]> {
  const clones: Clone[] = [];
  for (const name of await entries(cacheDir)) {
    const match = cloneName.exec(name);
    if (!match) continue;
    const path = join(cacheDir, name);
    const info = await stat(path).catch(() => undefined);
    if (!info) continue;
    clones.push({
      projectId: Number(match[1]),
      path,
      staging: match[2] !== undefined,
      lastUsedMs: info.mtimeMs,
      bytes: await sizeOf(path),
    });
  }
  return clones.sort((a, b) => a.lastUsedMs - b.lastUsedMs);
}

async function sweepRuns(input: SweepInput) {
  let removed = 0;
  for (const name of await entries(input.runDir)) {
    const path = join(input.runDir, name);
    if (input.activeRuns.has(path)) continue;
    await rm(path, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

/**
 * Removes Run directories no live Run owns, then clones by age and, oldest
 * first, until the cache fits its size limit. A clone in use, or whose
 * project lock is held, is never removed; the in-use check and taking the
 * lock happen in the same tick, so no Run can start on a clone being removed.
 */
export async function sweepCache(input: SweepInput): Promise<SweepReport> {
  const runs = await sweepRuns(input);
  const clones = await listClones(input.cacheDir);
  let total = clones.reduce((sum, clone) => sum + clone.bytes, 0);
  let removed = 0;
  const now = Date.now();
  for (const clone of clones) {
    const expired = clone.staging || now - clone.lastUsedMs > input.maxAgeMs;
    if (!expired && total <= input.maxSizeBytes) continue;
    if (input.inUse(clone.projectId)) continue;
    await input.withLock(clone.projectId, () =>
      rm(clone.path, { recursive: true, force: true }),
    );
    total -= clone.bytes;
    removed += 1;
  }
  return { clones: removed, runs };
}
