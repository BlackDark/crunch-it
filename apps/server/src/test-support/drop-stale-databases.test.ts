import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { dropStaleTestDatabases } from "./drop-stale-databases.ts";

describe("dropStaleTestDatabases", () => {
  it("drops test databases older than 15 minutes and keeps fresh ones", async () => {
    const admin = postgres(process.env.TEST_DATABASE_URL as string, {
      max: 1,
      onnotice: () => {},
    });
    const old = `test_${Date.now() - 2 * 60 * 60 * 1000}_aaaaaaaaaaaa`;
    const fresh = `test_${Date.now()}_bbbbbbbbbbbb`;
    await admin.unsafe(`create database ${old}`);
    await admin.unsafe(`create database ${fresh}`);

    await dropStaleTestDatabases();

    const rows = await admin<{ datname: string }[]>`
      select datname from pg_database where datname in ${admin([old, fresh])}`;
    await admin.unsafe(`drop database if exists ${fresh}`);
    await admin.end();
    expect(rows.map((r) => r.datname)).toEqual([fresh]);
  });
});
