import {
  type ProfileSpec,
  packageSources,
  profileSpecHash,
  type Result,
} from "@crunch-it/core";
import type { Sql } from "../db/client.ts";

export type StoredSpec = {
  id: number;
  hash: string;
  spec: ProfileSpec;
  status: "pending" | "building" | "ready" | "failed" | "pruned";
  active: boolean;
  author: string;
  buildError: string | null;
  createdAt: Date;
};

const columns = (sql: Sql) => sql`
  id::int, hash, spec, status, active, author,
  build_error as "buildError", created_at as "createdAt"`;

export const profileChannel = "crunch_it_profile_spec";

const seedLockId = 7_319_840_311_046_002n;

/** Integrity hashes of the packages still in `spec`, so a changed pin is not checked against its old hash. */
function keptIntegrity(spec: ProfileSpec) {
  const pins = new Set(
    packageSources(spec).flatMap((p) =>
      p.kind === "npm" ? [`${p.name}@${p.version}`] : [],
    ),
  );
  return Object.fromEntries(
    Object.entries(spec.integrity ?? {}).filter(([pin]) => pins.has(pin)),
  );
}

export async function insertSpec(
  sql: Sql,
  spec: ProfileSpec,
  author: string,
): Promise<StoredSpec> {
  const stored = { ...spec, integrity: keptIntegrity(spec) };
  const [row] = await sql<StoredSpec[]>`
    insert into profile_spec (hash, spec, author)
    values (${profileSpecHash(stored)}, ${sql.json(stored)}, ${author})
    returning ${columns(sql)}`;
  if (!row) throw new Error("insert into profile_spec returned no row");
  await sql`select pg_notify(${profileChannel}, ${String(row.id)})`;
  return row;
}

/** Writes the host config's spec as the first one when the table is empty. */
export async function seedSpec(sql: Sql, seed: ProfileSpec) {
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${seedLockId})`;
    const [existing] = await tx`select 1 from profile_spec limit 1`;
    if (!existing) await insertSpec(tx as unknown as Sql, seed, "host config");
  });
}

/** What the CLI edits: the newest spec that can still become active, else the seed. */
export async function baseSpec(sql: Sql, seed: ProfileSpec) {
  const [row] = await sql<{ spec: ProfileSpec }[]>`
    select spec from profile_spec
    where status in ('pending', 'building', 'ready')
    order by id desc limit 1`;
  return row?.spec ?? seed;
}

export const listSpecs = (sql: Sql) =>
  sql<StoredSpec[]>`select ${columns(sql)} from profile_spec order by id`;

export async function findSpec(
  sql: Sql,
  id: number | undefined,
): Promise<StoredSpec | undefined> {
  const [row] =
    id === undefined
      ? await sql<
          StoredSpec[]
        >`select ${columns(sql)} from profile_spec where active`
      : await sql<
          StoredSpec[]
        >`select ${columns(sql)} from profile_spec where id = ${id}`;
  return row;
}

export async function activateSpec(
  sql: Sql,
  id: number,
): Promise<Result<StoredSpec>> {
  return sql.begin(async (tx) => {
    const [row] = await tx<{ status: string; built: boolean }[]>`
      select status, exists (
        select 1 from profile_artifact where profile_spec_id = ${id}
      ) as built
      from profile_spec where id = ${id} for update`;
    if (!row) return { ok: false as const, error: `no profile spec ${id}` };
    if (row.status !== "ready" || !row.built)
      return {
        ok: false as const,
        error: `profile spec ${id} is ${row.status}; only a ready spec can be activated`,
      };
    await tx`update profile_spec set active = false where active and id <> ${id}`;
    await tx`update profile_spec set active = true where id = ${id}`;
    const activated = await findSpec(tx as unknown as Sql, id);
    if (!activated) throw new Error(`profile spec ${id} vanished`);
    return { ok: true as const, value: activated };
  });
}

/** Activates `id`, or the newest ready spec older than the active one. */
export async function rollbackSpec(
  sql: Sql,
  id?: number,
): Promise<Result<StoredSpec>> {
  if (id !== undefined) return activateSpec(sql, id);
  const [row] = await sql<{ id: number }[]>`
    select id::int from profile_spec
    where status = 'ready'
      and id < coalesce((select id from profile_spec where active), 0)
    order by id desc limit 1`;
  if (!row)
    return {
      ok: false,
      error: "no earlier ready profile spec to roll back to",
    };
  return activateSpec(sql, row.id);
}
