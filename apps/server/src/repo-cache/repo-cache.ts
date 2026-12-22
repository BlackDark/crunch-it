import { randomUUID } from "node:crypto";
import { chmod, mkdir, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { branchRef, type Result } from "@crunch-it/core";
import {
  changedBlobs,
  ensureClone,
  fetchObjects,
  fetchRefs,
  isAncestor,
  missingObjects,
  patchBetween,
} from "./clone.ts";
import {
  directoryMode,
  exportTree,
  listTree,
  type TreeEntry,
} from "./export.ts";
import type { ForgeAuth } from "./git.ts";
import { keyedLock } from "./keyed-lock.ts";
import { sweepCache } from "./sweep.ts";

export type { ForgeAuth } from "./git.ts";

export type ContextRef = { kind: "head" } | { kind: "branch"; name: string };

export type RunCheckout = {
  projectId: number;
  remoteUrl: string;
  auth?: ForgeAuth;
  targetBranch: string;
  mergeRequestIid: number;
  /** The head read from the live merge request at Run start. */
  headSha: string;
  baseSha?: string;
  lastReviewedSha?: string;
  contextRef: ContextRef;
};

export type OpenRunError =
  | { kind: "invalid_input"; message: string }
  /** The merge request ref no longer contains the pinned head: the Run ends `skipped` or `superseded`. */
  | { kind: "head_not_in_merge_request" }
  | { kind: "missing_commit"; sha: string }
  | { kind: "failed"; message: string };

export type RunWorkspace = {
  dir: string;
  repo: string;
  context: string;
  snapshot: string;
  agent: string;
  tmp: string;
  /** Hunks from the merge request base to the head, from the cached clone. */
  patch(paths: string[]): Promise<Result<string>>;
  release(): Promise<void>;
};

export type RepoCacheOptions = {
  cacheDir: string;
  runDir: string;
  maxAgeMs: number;
  maxSizeBytes: number;
  /**
   * Pauses before fetching the merge request ref again while it does not yet
   * contain the head the API reported: GitLab can move the API head first.
   */
  refWaitsMs?: number[];
  sleep?: (ms: number) => Promise<void>;
};

const defaultRefWaitsMs = [250, 500, 1000, 2000];

const runLayout = {
  repo: directoryMode,
  context: directoryMode,
  snapshot: directoryMode,
  agent: 0o2770,
  tmp: 0o2770,
} as const;

const contextSkillsPath = ".agents/skills";
const blobModes = new Set(["100644", "100755", "120000"]);
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

type ValidCheckout = RunCheckout & {
  targetRef: string;
  contextBranchRef: string | undefined;
};

function validate(checkout: RunCheckout): Result<ValidCheckout, string> {
  const target = branchRef(checkout.targetBranch);
  if (!target.ok) return target;
  let contextBranchRef: string | undefined;
  if (checkout.contextRef.kind === "branch") {
    const context = branchRef(checkout.contextRef.name);
    if (!context.ok) return context;
    contextBranchRef = context.value;
  }
  if (
    !Number.isSafeInteger(checkout.mergeRequestIid) ||
    checkout.mergeRequestIid < 1
  ) {
    return { ok: false, error: "merge request iid must be a positive integer" };
  }
  for (const sha of [
    checkout.headSha,
    checkout.baseSha,
    checkout.lastReviewedSha,
  ]) {
    if (sha !== undefined && !objectId.test(sha)) {
      return { ok: false, error: `not a commit id: ${JSON.stringify(sha)}` };
    }
  }
  return {
    ok: true,
    value: { ...checkout, targetRef: target.value, contextBranchRef },
  };
}

const trackingRef = (branch: string) =>
  branch.replace(/^refs\/heads\//, "refs/remotes/origin/");
const mergeRequestRef = (iid: number) => `refs/merge-requests/${iid}/head`;

function contextDestination(entry: TreeEntry) {
  if (entry.path === "AGENTS.md") return "AGENTS.md";
  if (entry.path.startsWith(`${contextSkillsPath}/`)) {
    return `skills/${entry.path.slice(contextSkillsPath.length + 1)}`;
  }
  return undefined;
}

export async function makeRunDirectory(
  runDir: string,
  dir = join(runDir, randomUUID()),
) {
  await mkdir(runDir, { recursive: true });
  await mkdir(dir, { mode: directoryMode });
  await chmod(dir, directoryMode);
  for (const [name, mode] of Object.entries(runLayout)) {
    await mkdir(join(dir, name), { mode });
    await chmod(join(dir, name), mode);
  }
  return dir;
}

export function createRepoCache(options: RepoCacheOptions) {
  const lock = keyedLock();
  const users = new Map<number, number>();
  const activeRuns = new Set<string>();
  const clonePath = (projectId: number) =>
    join(options.cacheDir, `project-${projectId}.git`);

  const touch = async (projectId: number) => {
    const now = new Date();
    await utimes(clonePath(projectId), now, now).catch(() => {});
  };

  /** Fetches the merge request ref again until it holds the head, or gives up. */
  async function mergeRequestContains(
    gitDir: string,
    run: ValidCheckout,
    mrRef: string,
  ): Promise<Result<void, OpenRunError>> {
    for (const waitMs of [
      ...(options.refWaitsMs ?? defaultRefWaitsMs),
      undefined,
    ]) {
      if (await isAncestor(gitDir, run.headSha, mrRef))
        return { ok: true, value: undefined };
      if (waitMs === undefined) break;
      await (options.sleep ?? sleep)(waitMs);
      const fetched = await fetchRefs(gitDir, [`+${mrRef}:${mrRef}`], run.auth);
      if (!fetched.ok)
        return { ok: false, error: { kind: "failed", message: fetched.error } };
    }
    return { ok: false, error: { kind: "head_not_in_merge_request" } };
  }

  async function fetchCommits(
    gitDir: string,
    run: ValidCheckout,
  ): Promise<Result<void, OpenRunError>> {
    const refspecs = [run.targetRef, run.contextBranchRef]
      .filter((ref) => ref !== undefined)
      .map((ref) => `+${ref}:${trackingRef(ref)}`);
    const mrRef = mergeRequestRef(run.mergeRequestIid);
    const fetched = await fetchRefs(
      gitDir,
      [...new Set([...refspecs, `+${mrRef}:${mrRef}`])],
      run.auth,
    );
    if (!fetched.ok)
      return { ok: false, error: { kind: "failed", message: fetched.error } };
    const contained = await mergeRequestContains(gitDir, run, mrRef);
    if (!contained.ok) return contained;
    const others = [run.baseSha, run.lastReviewedSha].filter(
      (sha) => sha !== undefined,
    );
    const absent = await missingObjects(gitDir, others);
    if (!absent.ok)
      return { ok: false, error: { kind: "failed", message: absent.error } };
    await fetchObjects(gitDir, absent.value, run.auth);
    const stillAbsent = await missingObjects(gitDir, absent.value);
    if (!stillAbsent.ok) {
      return {
        ok: false,
        error: { kind: "failed", message: stillAbsent.error },
      };
    }
    const [sha] = stillAbsent.value;
    if (sha !== undefined)
      return { ok: false, error: { kind: "missing_commit", sha } };
    return { ok: true, value: undefined };
  }

  async function prepare(
    run: ValidCheckout,
  ): Promise<Result<RunWorkspace, OpenRunError>> {
    const gitDir = clonePath(run.projectId);
    const fail = (message: string) =>
      ({ ok: false, error: { kind: "failed", message } }) as const;

    await mkdir(options.cacheDir, { recursive: true });
    const cloned = await ensureClone(gitDir, run.remoteUrl);
    if (!cloned.ok) return fail(cloned.error);
    const fetched = await fetchCommits(gitDir, run);
    if (!fetched.ok) return fetched;

    const contextCommit =
      run.contextBranchRef === undefined
        ? run.headSha
        : trackingRef(run.contextBranchRef);
    const headTree = await listTree(gitDir, run.headSha);
    if (!headTree.ok) return fail(headTree.error);
    const contextTree = await listTree(gitDir, contextCommit, [
      "AGENTS.md",
      contextSkillsPath,
    ]);
    if (!contextTree.ok) return fail(contextTree.error);

    const needed = [...headTree.value, ...contextTree.value]
      .filter((entry) => blobModes.has(entry.mode))
      .map((entry) => entry.oid);
    for (const from of [run.baseSha, run.lastReviewedSha]) {
      if (from === undefined) continue;
      const changed = await changedBlobs(gitDir, from, run.headSha);
      if (!changed.ok) return fail(changed.error);
      needed.push(...changed.value);
    }
    const missing = await missingObjects(gitDir, [...new Set(needed)]);
    if (!missing.ok) return fail(missing.error);
    const blobs = await fetchObjects(gitDir, missing.value, run.auth);
    if (!blobs.ok) return fail(blobs.error);

    const dir = join(options.runDir, randomUUID());
    // Before it exists, so a concurrent sweep never takes it for a leftover.
    activeRuns.add(dir);
    const workspace = {
      dir,
      repo: join(dir, "repo"),
      context: join(dir, "context"),
      snapshot: join(dir, "snapshot"),
      agent: join(dir, "agent"),
      tmp: join(dir, "tmp"),
    };
    try {
      await makeRunDirectory(options.runDir, dir);
      const exported = await exportTree(
        gitDir,
        headTree.value,
        workspace.repo,
        { destination: (entry) => entry.path, symlinks: true },
      );
      const context = exported.ok
        ? await exportTree(gitDir, contextTree.value, workspace.context, {
            destination: contextDestination,
            symlinks: false,
          })
        : exported;
      if (!context.ok) throw new Error(context.error);
    } catch (error) {
      await removeRun(dir);
      return fail((error as Error).message);
    }
    await touch(run.projectId);

    let released = false;
    return {
      ok: true,
      value: {
        ...workspace,
        patch: (paths) =>
          patchBetween(gitDir, run.baseSha ?? run.headSha, run.headSha, paths),
        release: async () => {
          if (released) return;
          released = true;
          await removeRun(dir);
          await touch(run.projectId);
          release(run.projectId);
        },
      },
    };
  }

  async function removeRun(dir: string) {
    try {
      await rm(dir, { recursive: true, force: true });
    } finally {
      // The next sweep retries a failed removal.
      activeRuns.delete(dir);
    }
  }

  function release(projectId: number) {
    const count = (users.get(projectId) ?? 1) - 1;
    if (count > 0) users.set(projectId, count);
    else users.delete(projectId);
  }

  async function openRun(
    checkout: RunCheckout,
  ): Promise<Result<RunWorkspace, OpenRunError>> {
    const valid = validate(checkout);
    if (!valid.ok) {
      return {
        ok: false,
        error: { kind: "invalid_input", message: valid.error },
      };
    }
    const { projectId } = checkout;
    users.set(projectId, (users.get(projectId) ?? 0) + 1);
    let opened: Result<RunWorkspace, OpenRunError> | undefined;
    try {
      opened = await lock.run(String(projectId), () => prepare(valid.value));
      return opened;
    } catch (error) {
      return {
        ok: false,
        error: { kind: "failed", message: (error as Error).message },
      };
    } finally {
      if (!opened?.ok) release(projectId);
    }
  }

  return {
    openRun,
    sweep: () =>
      sweepCache({
        ...options,
        activeRuns,
        inUse: (projectId) =>
          users.has(projectId) || lock.busy(String(projectId)),
        withLock: (projectId, work) => lock.run(String(projectId), work),
      }),
  };
}

export type RepoCache = ReturnType<typeof createRepoCache>;
