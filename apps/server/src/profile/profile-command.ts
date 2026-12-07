import {
  type HostConfig,
  type ProfileSpec,
  parsePackageSource,
  type Result,
  withoutPackage,
  withPackage,
} from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import {
  activateSpec,
  baseSpec,
  findSpec,
  insertSpec,
  listSpecs,
  rollbackSpec,
  type StoredSpec,
} from "./spec-store.ts";

type Env = Record<string, string | undefined>;
export type ProfileCommandDeps = { sql: Sql; config: HostConfig; env: Env };

const usage = [
  "usage: crunch-it profile add <source> [--integrity <sha512-...>]",
  "       crunch-it profile update <source> [--integrity <sha512-...>]",
  "       crunch-it profile remove <name>",
  "       crunch-it profile list | show [id] | activate <id> | rollback [id]",
].join("\n");

const fail = (error: string) => ({ ok: false as const, error });

function specId(arg: string | undefined): Result<number | undefined> {
  if (arg === undefined) return { ok: true, value: undefined };
  return /^\d+$/.test(arg)
    ? { ok: true, value: Number(arg) }
    : fail(`invalid profile spec id ${arg}`);
}

function describe(row: StoredSpec) {
  const packages = (row.spec.packages ?? []).join(" ");
  return [
    row.id,
    row.status,
    row.active ? "active" : "-",
    row.hash.slice(0, 12),
    row.createdAt.toISOString(),
    row.author,
    packages,
  ].join("\t");
}

function pinIntegrity(
  spec: ProfileSpec,
  source: string,
  integrity: string | undefined,
): Result<ProfileSpec> {
  if (integrity === undefined) return { ok: true, value: spec };
  const parsed = parsePackageSource(source);
  if (!parsed.ok) return parsed;
  if (parsed.value.kind !== "npm")
    return fail("--integrity applies to npm packages only");
  if (!integrity.startsWith("sha512-"))
    return fail("--integrity must be a sha512- integrity hash");
  const pin = `${parsed.value.name}@${parsed.value.version}`;
  return {
    ok: true,
    value: { ...spec, integrity: { ...spec.integrity, [pin]: integrity } },
  };
}

async function edit(
  deps: ProfileCommandDeps,
  change: (spec: ProfileSpec) => Result<ProfileSpec>,
): Promise<Result<string>> {
  const changed = change(await baseSpec(deps.sql, deps.config.profile));
  if (!changed.ok) return changed;
  const row = await insertSpec(deps.sql, changed.value, deps.env.USER ?? "cli");
  return {
    ok: true,
    value: `profile spec ${row.id} pending; a builder builds it, then run crunch-it profile activate ${row.id}`,
  };
}

function editPackage(
  deps: ProfileCommandDeps,
  args: string[],
  mustExist: boolean,
) {
  const [source, flag, integrity, ...rest] = args;
  if (source === undefined || rest.length > 0) return fail(usage);
  if (flag !== undefined && (flag !== "--integrity" || integrity === undefined))
    return fail(usage);
  return edit(deps, (spec) => {
    const parsed = parsePackageSource(source);
    if (!parsed.ok) return parsed;
    const listed = withoutPackage(spec, parsed.value.name).ok;
    if (mustExist && !listed)
      return fail(`${parsed.value.name} is not in the profile; use add`);
    if (!mustExist && listed)
      return fail(`${parsed.value.name} is already in the profile; use update`);
    const added = withPackage(spec, source);
    return added.ok ? pinIntegrity(added.value, source, integrity) : added;
  });
}

const shown = (row: StoredSpec | undefined, id: number | undefined) =>
  row
    ? { ok: true as const, value: JSON.stringify(row, null, 2) }
    : fail(
        id === undefined ? "no active profile spec" : `no profile spec ${id}`,
      );

export async function runProfileCommand(
  deps: ProfileCommandDeps,
  args: string[],
): Promise<Result<string>> {
  const [action, ...rest] = args;
  const one = rest.length <= 1 ? specId(rest[0]) : fail(usage);
  switch (action) {
    case "add":
      return editPackage(deps, rest, false);
    case "update":
      return editPackage(deps, rest, true);
    case "remove": {
      const [name] = rest;
      if (name === undefined || rest.length > 1) return fail(usage);
      return edit(deps, (spec) => withoutPackage(spec, name));
    }
    case "list":
      if (rest.length > 0) return fail(usage);
      return {
        ok: true,
        value: (await listSpecs(deps.sql)).map(describe).join("\n"),
      };
    case "show":
      if (!one.ok) return one;
      return shown(await findSpec(deps.sql, one.value), one.value);
    case "activate": {
      if (!one.ok) return one;
      if (one.value === undefined) return fail(usage);
      const activated = await activateSpec(deps.sql, one.value);
      return activated.ok
        ? { ok: true, value: `profile spec ${activated.value.id} is active` }
        : activated;
    }
    case "rollback": {
      if (!one.ok) return one;
      const rolledBack = await rollbackSpec(deps.sql, one.value);
      return rolledBack.ok
        ? { ok: true, value: `profile spec ${rolledBack.value.id} is active` }
        : rolledBack;
    }
    default:
      return fail(usage);
  }
}
