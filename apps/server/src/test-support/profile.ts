import type { ProfileSpec } from "@crunch-it/core";
import type postgres from "postgres";

export type SpecRow = {
  id: number;
  status: string;
  active: boolean;
  author: string;
  buildError: string | null;
  spec: Required<ProfileSpec>;
};

export const specRows = (sql: postgres.Sql) =>
  sql<SpecRow[]>`
    select id::int, status, active, author, build_error as "buildError", spec
    from profile_spec order by id`;

/** A ready spec with an empty artifact, as if a builder had built it. */
export async function markReady(sql: postgres.Sql, id: number | undefined) {
  await sql`update profile_spec set status = 'ready' where id = ${id ?? 0}`;
  await sql`
    insert into profile_artifact (profile_spec_id, sha256, size_bytes, unpacked_bytes, chunk_count)
    values (${id ?? 0}, ${"0".repeat(64)}, 0, 0, 0)`;
}
