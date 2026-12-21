import { rename, rm, stat } from "node:fs/promises";
import type { Result } from "@crunch-it/core";
import { type ForgeAuth, runGit } from "./git.ts";

const fetchOptions = [
  "fetch",
  "--quiet",
  "--no-tags",
  "--no-write-fetch-head",
  "--no-recurse-submodules",
  "--filter=blob:none",
];

const partialCloneConfig: [string, string][] = [
  ["core.repositoryformatversion", "1"],
  ["extensions.partialClone", "origin"],
  ["remote.origin.promisor", "true"],
  ["remote.origin.partialCloneFilter", "blob:none"],
];

async function exists(path: string) {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** Creates the bare partial clone in a temporary directory and renames it into place, so a crash never leaves a half-initialised clone. */
export async function ensureClone(
  gitDir: string,
  remoteUrl: string,
): Promise<Result<void>> {
  if (!(await exists(`${gitDir}/HEAD`))) {
    const staging = `${gitDir}.tmp`;
    await rm(staging, { recursive: true, force: true });
    const init = await runGit({
      gitDir: staging,
      args: ["init", "--bare", "--quiet", "--template="],
    });
    if (!init.ok) return init;
    for (const [key, value] of partialCloneConfig) {
      const set = await runGit({
        gitDir: staging,
        args: ["config", key, value],
      });
      if (!set.ok) return set;
    }
    await rm(gitDir, { recursive: true, force: true });
    await rename(staging, gitDir);
  }
  return runGit({
    gitDir,
    args: ["config", "remote.origin.url", remoteUrl],
  }).then((result) => (result.ok ? { ok: true, value: undefined } : result));
}

export async function fetchRefs(
  gitDir: string,
  refspecs: string[],
  auth: ForgeAuth | undefined,
): Promise<Result<void>> {
  const fetched = await runGit({
    gitDir,
    auth,
    args: [...fetchOptions, "--", "origin", ...refspecs],
  });
  return fetched.ok ? { ok: true, value: undefined } : fetched;
}

/**
 * Fetches objects by id in one request, the way git's own promisor fetch does.
 * Like git, it skips negotiation: GitLab (Gitaly) leaves out a wanted blob
 * reachable from a commit the clone announces as `have`.
 */
export async function fetchObjects(
  gitDir: string,
  oids: string[],
  auth: ForgeAuth | undefined,
): Promise<Result<void>> {
  if (oids.length === 0) return { ok: true, value: undefined };
  const fetched = await runGit({
    gitDir,
    auth,
    args: [
      "-c",
      "fetch.negotiationAlgorithm=noop",
      ...fetchOptions,
      "--stdin",
      "--",
      "origin",
    ],
    input: oids.map((oid) => `${oid}\n`).join(""),
  });
  return fetched.ok ? { ok: true, value: undefined } : fetched;
}

export async function missingObjects(
  gitDir: string,
  oids: string[],
): Promise<Result<string[]>> {
  if (oids.length === 0) return { ok: true, value: [] };
  const checked = await runGit({
    gitDir,
    args: ["cat-file", "--batch-check"],
    input: oids.map((oid) => `${oid}\n`).join(""),
  });
  if (!checked.ok) return checked;
  const missing = checked.value
    .toString()
    .split("\n")
    .filter((line) => line.endsWith(" missing"))
    .map((line) => line.slice(0, -" missing".length));
  return { ok: true, value: missing };
}

export async function isAncestor(
  gitDir: string,
  commit: string,
  ref: string,
): Promise<boolean> {
  const checked = await runGit({
    gitDir,
    args: ["merge-base", "--is-ancestor", commit, ref],
  });
  return checked.ok;
}

/** Old-side blob ids of every file that differs between two commits; a diff needs them besides the head tree. */
export async function changedBlobs(
  gitDir: string,
  from: string,
  to: string,
): Promise<Result<string[]>> {
  const diffed = await runGit({
    gitDir,
    args: ["diff-tree", "-r", "-z", "--no-renames", from, to],
  });
  if (!diffed.ok) return diffed;
  const oids = diffed.value
    .toString()
    .split("\0")
    .filter((field) => field.startsWith(":"))
    .map((field) => field.slice(1).split(" "))
    .filter(([mode]) => mode !== "000000" && mode !== "160000")
    .map(([, , oid = ""]) => oid);
  return { ok: true, value: oids };
}

/**
 * The hunks between two commits for the given paths, shaped like GitLab's
 * `diff` field: each file section from its first `@@`, without the
 * `diff --git` headers. Empty when git shows no hunk, as for a binary file.
 * Paths are literal, not pathspec patterns.
 */
export async function patchBetween(
  gitDir: string,
  from: string,
  to: string,
  paths: string[],
): Promise<Result<string>> {
  const diffed = await runGit({
    gitDir,
    args: [
      "--literal-pathspecs",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--find-renames",
      from,
      to,
      "--",
      ...paths,
    ],
  });
  if (!diffed.ok) return diffed;
  const hunks = diffed.value
    .toString()
    .split(/^diff --git /m)
    .map((section) => {
      const hunk = section.indexOf("\n@@");
      return hunk < 0 ? "" : section.slice(hunk + 1);
    });
  return { ok: true, value: hunks.join("") };
}
