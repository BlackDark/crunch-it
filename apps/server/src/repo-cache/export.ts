import {
  lstat,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, posix, sep } from "node:path";
import type { Result } from "@crunch-it/core";
import { readBlobs, runGit } from "./git.ts";

export type TreeEntry = {
  mode: string;
  oid: string;
  path: string;
};

export const directoryMode = 0o2750;
const fileMode = 0o640;
const executableMode = 0o750;

const regularFile = "100644";
const executableFile = "100755";
const symbolicLink = "120000";

export async function listTree(
  gitDir: string,
  commit: string,
  paths: string[] = [],
): Promise<Result<TreeEntry[]>> {
  const listed = await runGit({
    gitDir,
    args: ["ls-tree", "-r", "-z", "--full-tree", commit, "--", ...paths],
  });
  if (!listed.ok) return listed;
  const entries = listed.value
    .toString()
    .split("\0")
    .filter((line) => line !== "")
    .map((line) => {
      const tab = line.indexOf("\t");
      const [mode = "", , oid = ""] = line.slice(0, tab).split(" ");
      return { mode, oid, path: line.slice(tab + 1) };
    });
  return { ok: true, value: entries };
}

function isSafePath(path: string) {
  return path
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        part.toLowerCase() !== ".git",
    );
}

function staysInside(path: string, target: string) {
  if (isAbsolute(target) || target.startsWith("/")) return false;
  const resolved = posix.normalize(posix.join(posix.dirname(path), target));
  return resolved !== ".." && !resolved.startsWith("../");
}

/** Duplicate paths, for example on a case-insensitive file system. */
function ignoreCollision(error: NodeJS.ErrnoException) {
  if (error.code !== "EEXIST" && error.code !== "ENOTDIR") throw error;
}

export type ExportPlan = {
  /** Path in the export for each tree entry, or undefined to skip it. */
  destination: (entry: TreeEntry) => string | undefined;
  symlinks: boolean;
};

async function makeParents(root: string, path: string): Promise<boolean> {
  const parts = dirname(path)
    .split("/")
    .filter((part) => part !== ".");
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const existing = await lstat(current).catch(() => undefined);
    if (existing !== undefined) {
      if (!existing.isDirectory()) return false;
      continue;
    }
    await mkdir(current, { mode: directoryMode }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  return true;
}

/**
 * Writes blobs straight from the object store. Never `git archive` or
 * `checkout-index`: those honour `export-ignore`, filters and LFS. Symlinks
 * are written last, so no file write can follow one, and every symlink whose
 * real path leaves `root` (or that points nowhere) is removed again.
 */
export async function exportTree(
  gitDir: string,
  entries: TreeEntry[],
  root: string,
  plan: ExportPlan,
): Promise<Result<void>> {
  const files = new Map<string, { path: string; mode: number }[]>();
  const links = new Map<string, string[]>();
  for (const entry of entries) {
    const path = plan.destination(entry);
    if (path === undefined || !isSafePath(path)) continue;
    if (entry.mode === regularFile || entry.mode === executableFile) {
      const mode = entry.mode === executableFile ? executableMode : fileMode;
      files.set(entry.oid, [...(files.get(entry.oid) ?? []), { path, mode }]);
    } else if (entry.mode === symbolicLink && plan.symlinks) {
      links.set(entry.oid, [...(links.get(entry.oid) ?? []), path]);
    }
  }

  const linkTargets: { path: string; target: string }[] = [];
  const read = await readBlobs(
    gitDir,
    [...new Set([...files.keys(), ...links.keys()])],
    async (oid, content) => {
      for (const file of files.get(oid) ?? []) {
        await makeParents(root, file.path)
          .then(() =>
            writeFile(join(root, file.path), content, {
              flag: "wx",
              mode: file.mode,
            }),
          )
          .catch(ignoreCollision);
      }
      for (const path of links.get(oid) ?? []) {
        linkTargets.push({ path, target: content.toString() });
      }
    },
  );
  if (!read.ok) return read;

  const realRoot = await realpath(root);
  for (const link of linkTargets) {
    if (!staysInside(link.path, link.target)) continue;
    const safe = await makeParents(root, link.path).catch(() => false);
    if (!safe) continue;
    const parentRel = dirname(link.path);
    const expectedParent =
      parentRel === "." ? realRoot : join(realRoot, parentRel);
    const realParent = await realpath(join(root, parentRel)).catch(
      () => undefined,
    );
    if (realParent !== expectedParent) continue;
    await symlink(link.target, join(root, link.path)).catch(ignoreCollision);
  }
  for (const link of linkTargets) {
    const path = join(root, link.path);
    const stat = await lstat(path).catch(() => undefined);
    if (!stat?.isSymbolicLink()) continue;
    const real = await realpath(path).catch(() => undefined);
    if (
      real === undefined ||
      !`${real}${sep}`.startsWith(`${realRoot}${sep}`)
    ) {
      await rm(path, { force: true });
    }
  }
  return { ok: true, value: undefined };
}
