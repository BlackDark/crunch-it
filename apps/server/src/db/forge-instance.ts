import { trimSlashes } from "@crunch-it/core";
import type { Sql } from "./client.ts";

/** The `forge_instance` row of a base URL, whatever its trailing slashes. */
export async function forgeInstanceIdOf(
  sql: Sql,
  baseUrl: string,
): Promise<number | undefined> {
  const [row] = await sql<{ id: string }[]>`
    select id from forge_instance
    where rtrim(base_url, '/') = ${trimSlashes(baseUrl)}`;
  return row ? Number(row.id) : undefined;
}
