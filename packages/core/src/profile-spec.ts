import { createHash } from "node:crypto";
import { z } from "zod";
import type { Result } from "./result.ts";
import { trimSlashes } from "./url.ts";

export type PackageSource =
  | { kind: "npm"; source: string; name: string; version: string }
  | { kind: "git"; source: string; name: string; ref: string };

const npmName = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;
const exactVersion = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const commitSha = /^[0-9a-f]{40}$/;

function parseNpm(source: string, spec: string): Result<PackageSource> {
  const at = spec.lastIndexOf("@");
  const name = at > 0 ? spec.slice(0, at) : spec;
  const version = at > 0 ? spec.slice(at + 1) : "";
  if (!npmName.test(name))
    return { ok: false, error: `${source}: invalid npm package name` };
  if (!exactVersion.test(version))
    return {
      ok: false,
      error: `${source}: pin an exact version, such as ${name}@1.2.3`,
    };
  return { ok: true, value: { kind: "npm", source, name, version } };
}

function gitName(url: string) {
  const scp = url.match(/^[\w.-]+@([^:/]+):(.+)$/);
  const bare = scp
    ? `${scp[1]}/${scp[2]}`
    : url.replace(/^[a-z+]+:\/\/([^@/]+@)?/, "");
  return trimSlashes(bare.replace(/\.git$/, ""));
}

function parseGit(source: string, spec: string): Result<PackageSource> {
  const at = spec.lastIndexOf("@");
  const ref = at > 0 ? spec.slice(at + 1) : "";
  const tagRefused = `${source}: pin a 40-character commit sha; tags and branches can move`;
  if (!commitSha.test(ref)) return { ok: false, error: tagRefused };
  const name = gitName(spec.slice(0, at));
  if (name.split("/").length < 3 || name.split("/").includes(".."))
    return { ok: false, error: `${source}: invalid git repository` };
  return { ok: true, value: { kind: "git", source, name, ref } };
}

/** An exact pin: `npm:<name>@<version>` or `git:<url>@<commit sha>`. */
export function parsePackageSource(source: string): Result<PackageSource> {
  if (source.startsWith("npm:")) return parseNpm(source, source.slice(4));
  if (source.startsWith("git:")) return parseGit(source, source.slice(4));
  return { ok: false, error: `${source}: start the source with npm: or git:` };
}

const reservedAgentFiles = new Set([
  "settings.json",
  "models.json",
  "auth.json",
]);

const agentFileName = z
  .string()
  .regex(/^[\w-][\w.-]*$/, "must be a plain file name")
  .refine((name) => !reservedAgentFiles.has(name), "is reserved by the engine");

export const profileSpecSchema = z.strictObject({
  packages: z
    .array(z.string())
    .superRefine((sources, ctx) => {
      const names = new Set<string>();
      for (const source of sources) {
        const parsed = parsePackageSource(source);
        if (!parsed.ok) ctx.addIssue({ code: "custom", message: parsed.error });
        else if (names.has(parsed.value.name))
          ctx.addIssue({
            code: "custom",
            message: `${parsed.value.name} is listed twice`,
          });
        else names.add(parsed.value.name);
      }
    })
    .default([]),
  /** The profile's global `AGENTS.md`. */
  agentsMd: z.string().min(1).optional(),
  /** Files copied into every Run's agent directory, such as `web-search.json`. */
  agentFiles: z.record(agentFileName, z.string()).default({}),
  /** npm integrity hashes keyed by `<name>@<version>`, pinned or recorded on the first build. */
  integrity: z.record(z.string(), z.string().regex(/^sha512-/)).default({}),
});
export type ProfileSpec = z.input<typeof profileSpecSchema>;

export function packageSources(spec: ProfileSpec): PackageSource[] {
  return (spec.packages ?? []).flatMap((source) => {
    const parsed = parsePackageSource(source);
    return parsed.ok ? [parsed.value] : [];
  });
}

/** The spec's identity: a hash of its content, independent of package order. */
export function profileSpecHash(spec: ProfileSpec) {
  const canonical = {
    packages: [...(spec.packages ?? [])].sort(),
    agentsMd: spec.agentsMd ?? null,
    agentFiles: Object.entries(spec.agentFiles ?? {}).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** Adds the package, or replaces the pin of the one with the same name. */
export function withPackage(
  spec: ProfileSpec,
  source: string,
): Result<ProfileSpec> {
  const parsed = parsePackageSource(source);
  if (!parsed.ok) return parsed;
  const others = packageSources(spec).filter(
    (p) => p.name !== parsed.value.name,
  );
  const packages = [...(spec.packages ?? [])];
  const index = packages.findIndex((s) => !others.some((p) => p.source === s));
  if (index < 0) packages.push(source);
  else packages[index] = source;
  return { ok: true, value: { ...spec, packages } };
}

export function withoutPackage(
  spec: ProfileSpec,
  name: string,
): Result<ProfileSpec> {
  const kept = packageSources(spec).filter((p) => p.name !== name);
  if (kept.length === (spec.packages ?? []).length)
    return { ok: false, error: `${name} is not in the profile` };
  return {
    ok: true,
    value: { ...spec, packages: kept.map((p) => p.source) },
  };
}
