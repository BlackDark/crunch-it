import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { Result } from "../host-config.ts";
import { connect } from "./client.ts";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);
const migrationLockId = 7_319_840_311_046_001n;

export async function migrateDatabase(
  databaseUrl: string,
): Promise<Result<void>> {
  const connected = await connect(databaseUrl, 1);
  if (!connected.ok) return connected;
  const sql = connected.value;
  try {
    await sql`select pg_advisory_lock(${migrationLockId})`;
    await migrate(drizzle(sql), { migrationsFolder });
    return { ok: true, value: undefined };
  } catch (error) {
    return {
      ok: false,
      error: `migration failed: ${(error as Error).message}`,
    };
  } finally {
    await sql.end();
  }
}
