import { spawn } from "node:child_process";
import type { Result } from "@crunch-it/core";

/** Credentials for one Forge, sent as an HTTP header to its origin only. */
export type ForgeAuth = { origin: string; authorization: string };

const hardening: [string, string][] = [
  ["core.hooksPath", "/dev/null"],
  ["credential.helper", ""],
  ["gc.auto", "0"],
  ["maintenance.auto", "false"],
  ["fetch.recurseSubmodules", "false"],
];

function configEnv(entries: [string, string][]) {
  const env: Record<string, string> = {
    GIT_CONFIG_COUNT: String(entries.length),
  };
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}

/**
 * A minimal environment: no inherited secrets, no global or system config,
 * no prompts, and no lazy fetch, so only an explicit `git fetch` touches the
 * network. The header is scoped to the Forge origin, never unscoped, so a
 * redirect cannot carry it to another host.
 */
export function gitEnv(gitDir: string, auth?: ForgeAuth) {
  const credentials: [string, string][] = auth
    ? [
        [
          `http.${new URL(auth.origin).origin}/.extraHeader`,
          `Authorization: ${auth.authorization}`,
        ],
      ]
    : [];
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: gitDir,
    GIT_DIR: gitDir,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_LFS_SKIP_SMUDGE: "1",
    ...configEnv([...hardening, ...credentials]),
  };
}

export type GitCommand = {
  gitDir: string;
  args: string[];
  input?: string;
  auth?: ForgeAuth;
  cwd?: string;
};

export function runGit(command: GitCommand): Promise<Result<Buffer>> {
  return new Promise((resolve) => {
    const child = spawn("git", command.args, {
      cwd: command.cwd ?? "/",
      env: gitEnv(command.gitDir, command.auth),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) =>
      resolve({ ok: false, error: `git ${command.args[0]}: ${error.message}` }),
    );
    child.on("close", (code) => {
      resolve(
        code === 0
          ? { ok: true, value: Buffer.concat(stdout) }
          : {
              ok: false,
              error: `git ${command.args[0]} exited ${code}: ${stderr.trim()}`,
            },
      );
    });
    child.stdin.on("error", () => {});
    child.stdin.end(command.input ?? "");
  });
}

/** Streams `git cat-file --batch`, calling `onBlob` once per object in request order. */
export async function readBlobs(
  gitDir: string,
  oids: string[],
  onBlob: (oid: string, content: Buffer) => Promise<void>,
): Promise<Result<void>> {
  const child = spawn("git", ["cat-file", "--batch"], {
    cwd: "/",
    env: gitEnv(gitDir),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve) => {
    child.on("close", resolve);
    child.on("error", (error) => {
      stderr ||= error.message;
      resolve(null);
    });
  });
  // git exits with requests unread when `onBlob` throws or an object is unusable.
  child.stdin.on("error", () => {});
  child.stdin.end(oids.map((oid) => `${oid}\n`).join(""));

  let header = Buffer.alloc(0);
  let body: { oid: string; remaining: number; chunks: Buffer[] } | undefined;
  let skipNewline = false;
  let failure: string | undefined;

  for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
    let rest = chunk;
    while (rest.length > 0 && failure === undefined) {
      if (skipNewline) {
        rest = rest.subarray(1);
        skipNewline = false;
        continue;
      }
      if (body) {
        const take = Math.min(body.remaining, rest.length);
        body.chunks.push(rest.subarray(0, take));
        body.remaining -= take;
        rest = rest.subarray(take);
        if (body.remaining === 0) {
          await onBlob(body.oid, Buffer.concat(body.chunks));
          body = undefined;
          skipNewline = true;
        }
        continue;
      }
      const newline = rest.indexOf(10);
      if (newline < 0) {
        header = Buffer.concat([header, rest]);
        break;
      }
      const line = Buffer.concat([
        header,
        rest.subarray(0, newline),
      ]).toString();
      header = Buffer.alloc(0);
      rest = rest.subarray(newline + 1);
      const [oid = "", type, size] = line.split(" ");
      if (type !== "blob" || size === undefined) {
        failure = `cat-file: ${line}`;
        break;
      }
      body = { oid, remaining: Number(size), chunks: [] };
      if (body.remaining === 0) {
        await onBlob(oid, Buffer.alloc(0));
        body = undefined;
        skipNewline = true;
      }
    }
    if (failure !== undefined) child.kill();
  }
  const code = await exited;
  if (failure !== undefined) return { ok: false, error: failure };
  if (code !== 0) {
    return { ok: false, error: `cat-file exited ${code}: ${stderr.trim()}` };
  }
  return { ok: true, value: undefined };
}
