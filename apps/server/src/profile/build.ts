import { spawn } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ProfileSpec,
  packageSources,
  profileSpecSchema,
  type Result,
} from "@crunch-it/core";

export type BuildLimits = { maxTarballBytes: number; maxUnpackedBytes: number };

export type BuiltProfile = {
  tarball: Buffer;
  unpackedBytes: number;
  integrity: Record<string, string>;
};

/** What a worker reads from an unpacked profile; paths are relative to it. */
export type ProfileManifest = {
  packageDirs: string[];
  agentsMd?: string;
  agentFiles: string[];
};

export const manifestFile = "profile.json";
export const agentFilesDir = "agent-files";

const piCli = join(
  dirname(
    fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")),
  ),
  "bundle",
  "cli.js",
);
const smokeScript = fileURLToPath(new URL("./smoke.ts", import.meta.url));
const outputLimit = 4096;

type Env = Record<string, string | undefined>;

export function run(
  command: string,
  args: string[],
  options: { env: Env; cwd?: string; signal?: AbortSignal },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env: options.env,
      cwd: options.cwd,
      signal: options.signal,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-outputLimit);
    });
    child.on("error", (error) => {
      stderr ||= error.message;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** Registry settings and proxies the operator gave the builder; never anything that runs scripts. */
function npmEnv(env: Env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        (/^npm_config_/i.test(name) && !/ignore_scripts/i.test(name)) ||
        /^(https?_proxy|no_proxy)$/i.test(name),
    ),
  );
}

// @types/bun is left out: its `fetch` type rejects the plain fetch stubs the tests pass around.
declare const Bun: { JSONC: { parse(text: string): unknown } };

/** A registry entry in `bun.lock`: resolution, registry, metadata, integrity. */
type LockedPackage = [string, string, unknown, string?];

async function installedIntegrity(profileDir: string) {
  const lock = Bun.JSONC.parse(
    await readFile(join(profileDir, "npm", "bun.lock"), "utf8"),
  ) as { packages?: Record<string, LockedPackage> };
  return (name: string) => lock.packages?.[name]?.[3];
}

async function checkIntegrity(
  profileDir: string,
  spec: ProfileSpec,
): Promise<Result<Record<string, string>>> {
  const npm = packageSources(spec).flatMap((p) =>
    p.kind === "npm" ? [p] : [],
  );
  if (npm.length === 0) return { ok: true, value: {} };
  const integrityOf = await installedIntegrity(profileDir);
  const recorded: Record<string, string> = {};
  for (const { name, version } of npm) {
    const pin = `${name}@${version}`;
    const actual = integrityOf(name);
    if (actual === undefined)
      return { ok: false, error: `${pin}: bun reported no integrity hash` };
    const expected = spec.integrity?.[pin];
    if (expected !== undefined && expected !== actual)
      return {
        ok: false,
        error: `${pin}: integrity ${actual} does not match the recorded ${expected}`,
      };
    recorded[pin] = actual;
  }
  return { ok: true, value: recorded };
}

async function treeSize(path: string): Promise<number> {
  const stat = await lstat(path);
  if (!stat.isDirectory()) return stat.size;
  const entries = await readdir(path);
  let total = 0;
  for (const entry of entries) total += await treeSize(join(path, entry));
  return total;
}

async function install(
  work: string,
  profileDir: string,
  spec: ProfileSpec,
  env: Env,
  signal?: AbortSignal,
): Promise<Result<void>> {
  const installEnv = {
    ...npmEnv(env),
    PATH: env.PATH,
    HOME: join(work, "home"),
    PI_CODING_AGENT_DIR: profileDir,
    BUN_INSTALL_CACHE_DIR: join(work, "bun-cache"),
  };
  for (const source of spec.packages ?? []) {
    const installed = await run(process.execPath, [piCli, "install", source], {
      env: installEnv,
      cwd: work,
      signal,
    });
    if (installed.code !== 0)
      return {
        ok: false,
        error: `pi install ${source} failed: ${installed.stderr.trim()}`,
      };
  }
  return { ok: true, value: undefined };
}

async function smokeTest(
  work: string,
  profileDir: string,
  spec: ProfileSpec,
  env: Env,
  signal?: AbortSignal,
): Promise<Result<string[]>> {
  const smokeTmp = join(work, "smoke-tmp");
  await mkdir(smokeTmp);
  const smoke = await run(
    process.execPath,
    [smokeScript, profileDir, JSON.stringify(spec.packages ?? [])],
    {
      env: {
        PATH: env.PATH,
        HOME: smokeTmp,
        TMPDIR: smokeTmp,
        PI_OFFLINE: "1",
      },
      cwd: smokeTmp,
      signal,
    },
  );
  if (smoke.code !== 0)
    return { ok: false, error: `smoke test failed: ${smoke.stderr.trim()}` };
  return { ok: true, value: JSON.parse(smoke.stdout) as string[] };
}

async function writeProfileFiles(
  profileDir: string,
  spec: ProfileSpec,
  packageDirs: string[],
) {
  const agentFiles = Object.entries(spec.agentFiles ?? {});
  await mkdir(join(profileDir, agentFilesDir));
  for (const [name, content] of agentFiles)
    await writeFile(join(profileDir, agentFilesDir, name), content);
  if (spec.agentsMd !== undefined)
    await writeFile(join(profileDir, "AGENTS.md"), spec.agentsMd);
  const manifest: ProfileManifest = {
    packageDirs,
    ...(spec.agentsMd !== undefined && { agentsMd: "AGENTS.md" }),
    agentFiles: agentFiles.map(([name]) => name),
  };
  await writeFile(join(profileDir, manifestFile), JSON.stringify(manifest));
}

async function steps(
  work: string,
  input: unknown,
  env: Env,
  limits: BuildLimits,
  signal?: AbortSignal,
): Promise<Result<BuiltProfile>> {
  const parsed = profileSpecSchema.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      error: parsed.error.issues.map((i) => i.message).join("; "),
    };
  const spec = parsed.data;
  const profileDir = join(work, "profile");
  await mkdir(profileDir);
  await writeFile(
    join(profileDir, "settings.json"),
    JSON.stringify({ npmCommand: ["bun", "--ignore-scripts"] }),
  );
  const installed = await install(work, profileDir, spec, env, signal);
  if (!installed.ok) return installed;
  const integrity = await checkIntegrity(profileDir, spec);
  if (!integrity.ok) return integrity;
  const smoked = await smokeTest(work, profileDir, spec, env, signal);
  if (!smoked.ok) return smoked;
  await writeProfileFiles(profileDir, spec, smoked.value);

  const unpackedBytes = await treeSize(profileDir);
  if (unpackedBytes > limits.maxUnpackedBytes)
    return {
      ok: false,
      error: `unpacked profile is ${unpackedBytes} bytes, over the limit of ${limits.maxUnpackedBytes}`,
    };
  const tarballPath = join(work, "profile.tgz");
  const packed = await run(
    "tar",
    ["-czf", tarballPath, "-C", profileDir, "."],
    {
      env: { PATH: env.PATH },
      signal,
    },
  );
  if (packed.code !== 0)
    return { ok: false, error: `tar failed: ${packed.stderr.trim()}` };
  const tarball = await readFile(tarballPath);
  if (tarball.length > limits.maxTarballBytes)
    return {
      ok: false,
      error: `profile tarball is ${tarball.length} bytes, over the limit of ${limits.maxTarballBytes}`,
    };
  return {
    ok: true,
    value: { tarball, unpackedBytes, integrity: integrity.value },
  };
}

/**
 * Installs the spec's packages with install scripts off into a fresh
 * directory, checks npm integrity hashes, smoke-tests that pi loads them and
 * packs the result.
 */
export async function buildProfile(
  spec: unknown,
  env: Env,
  limits: BuildLimits,
  signal?: AbortSignal,
): Promise<Result<BuiltProfile>> {
  const work = await mkdtemp(join(tmpdir(), "crunch-it-build-"));
  try {
    return await steps(work, spec, env, limits, signal);
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
