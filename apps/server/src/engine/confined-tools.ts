import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { Result } from "@crunch-it/core";
import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

export const confinedToolNames = ["read", "grep", "find", "ls"] as const;

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/**
 * Resolves a tool's path argument to a real path inside one of `roots`, which
 * must be real paths themselves. Rejects `..` outright and answers a missing
 * path like a forbidden one, so a call cannot probe for files outside.
 */
export async function confinePath(
  path: string | undefined,
  cwd: string,
  roots: string[],
): Promise<Result<string>> {
  const requested = path ?? ".";
  const denied = {
    ok: false,
    error: `Path not allowed or not found: ${requested}`,
  } as const;
  if (requested.split(/[\\/]/).includes("..")) return denied;
  const real = await realpath(resolve(cwd, requested)).catch(() => undefined);
  if (real === undefined || !roots.some((root) => inside(root, real)))
    return denied;
  return { ok: true, value: real };
}

// biome-ignore lint/suspicious/noExplicitAny: pi's tool definitions differ in their parameter schemas.
type AnyTool = ToolDefinition<any, any>;

function confine(tool: AnyTool, cwd: string, roots: string[]): AnyTool {
  return {
    ...tool,
    async execute(id, params: { path?: string }, signal, onUpdate, ctx) {
      const path = await confinePath(params.path, cwd, roots);
      if (!path.ok) throw new Error(path.error);
      return tool.execute(
        id,
        { ...params, path: path.value },
        signal,
        onUpdate,
        ctx,
      );
    },
  };
}

/**
 * Replacements for pi's `read`, `grep`, `find` and `ls`, which accept absolute
 * paths, `..` and symlinks out of the checkout (ADR 0002). `grep`, `find` and
 * `ls` stay in `repo`; `read` also reaches `readRoots`. The search itself runs
 * pi's ripgrep and fd, which do not follow symlinks below the checked path.
 */
export async function createConfinedTools(repo: string, readRoots: string[]) {
  const realRepo = await realpath(repo);
  const realReadRoots = [
    realRepo,
    ...(await Promise.all(
      readRoots.map((root) => realpath(root).catch(() => undefined)),
    )),
  ].filter((root) => root !== undefined);
  return [
    confine(createReadToolDefinition(realRepo), realRepo, realReadRoots),
    confine(createGrepToolDefinition(realRepo), realRepo, [realRepo]),
    confine(createFindToolDefinition(realRepo), realRepo, [realRepo]),
    confine(createLsToolDefinition(realRepo), realRepo, [realRepo]),
  ];
}
