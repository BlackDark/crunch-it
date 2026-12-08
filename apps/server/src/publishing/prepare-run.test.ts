import { runSnapshotSchema } from "@crunch-it/core";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "../db/migrate.ts";
import { createTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import { openFindings } from "./prepare-run.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("openFindings", () => {
  it("gives a Finding stored without a title or category a snapshot the engine accepts", async () => {
    const databaseUrl = await createTestDatabase();
    const migrated = await migrateDatabase(databaseUrl);
    if (!migrated.ok) throw new Error(migrated.error);
    const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
    cleanups.push(() => sql.end());
    const { projectId } = await seedProject(sql, { botUserId: 20 });
    const [cr] = await sql<{ id: string }[]>`
      insert into change_request (project_id, iid, state) values (${projectId}, 7, 'opened')
      returning id`;
    const [run] = await sql<{ id: string }[]>`
      insert into run (change_request_id, kind, state, not_before, max_wait_at)
      values (${cr?.id ?? 0}, 'review', 'completed', now(), now()) returning id`;
    await sql`
      insert into finding (change_request_id, first_run_id, severity, title,
        category, message, path, start_line, end_line, side, state)
      values (${cr?.id ?? 0}, ${run?.id ?? 0}, 'low', null, '   ', 'm',
        'a.ts', 1, 1, 'new', 'open'),
        (${cr?.id ?? 0}, ${run?.id ?? 0}, 'low', ${"\t"}, ${"\t\u00a0"}, 'm',
        'a.ts', 2, 2, 'new', 'open')`;

    const findings = await openFindings(sql, Number(cr?.id));

    expect(findings).toMatchObject([
      { title: "finding", category: "other" },
      { title: "finding", category: "other" },
    ]);
    expect(() =>
      runSnapshotSchema.shape.openFindings.parse(findings),
    ).not.toThrow();
  });
});
