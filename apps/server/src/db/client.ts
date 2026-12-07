import postgres from "postgres";
import type { Result } from "../host-config.ts";

export type Sql = postgres.Sql;

export async function connect(
  databaseUrl: string,
  max = 10,
): Promise<Result<Sql>> {
  const sql = postgres(databaseUrl, { max, onnotice: () => {} });
  try {
    await sql`select 1`;
    return { ok: true, value: sql };
  } catch (error) {
    await sql.end({ timeout: 0 });
    return {
      ok: false,
      error: `cannot connect to Postgres: ${(error as Error).message}`,
    };
  }
}

export async function isReachable(sql: Sql) {
  try {
    await sql`select 1`;
    return true;
  } catch {
    return false;
  }
}
