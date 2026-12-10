import { describe, expect, it } from "vitest";
import { seedRuns } from "../test-support/run-seed.ts";
import {
  acceptLearning,
  addLearning,
  editLearning,
  forgetLearning,
  type LearningTarget,
  listGroupLearnings,
  listLearnings,
  listProjectLearnings,
  promoteLearning,
  proposeLearning,
  resetLearnings,
  restoreReset,
  runLearnings,
  setLearningState,
} from "./learning-store.ts";

const caps = { maxActive: 3, maxActiveBytes: 8192, maxPending: 2 };

async function setup() {
  const { sql } = await seedRuns([
    { path: "platform/backend/api", findings: ["dismissed", "dismissed"] },
    { path: "platform/backend/other" },
    { path: "platform-ops/app" },
    { path: "platform/elsewhere", forge: "https://b.test" },
  ]);
  const projects = await sql<{ id: string; path: string }[]>`
    select id, path from project order by id`;
  const target = (index: number): LearningTarget => ({
    forgeInstanceId: 1,
    projectId: Number(projects[index]?.id),
    projectPath: projects[index]?.path ?? "",
  });
  const findings = await sql<
    { id: string }[]
  >`select id from finding order by id`;
  return {
    sql,
    api: target(0),
    other: target(1),
    ops: target(2),
    findingIds: findings.map((f) => Number(f.id)),
  };
}

const maintainer = (text: string) => ({
  text,
  active: true,
  source: "command" as const,
  author: "maria",
});
const developer = (text: string) => ({
  ...maintainer(text),
  active: false,
  author: "dev",
});

async function value<T>(
  result: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>,
) {
  const settled = await result;
  if (!settled.ok) throw new Error(JSON.stringify(settled.error));
  return settled.value;
}

const states = async (sql: Awaited<ReturnType<typeof setup>>["sql"]) =>
  Object.fromEntries(
    (
      await sql<{ id: string; state: string }[]>`
        select id, state from learning order by id`
    ).map((row) => [Number(row.id), row.state]),
  );

describe("learning lifecycle", () => {
  it("creates an active Learning for a Maintainer and a pending one for a Developer, which a Maintainer accepts", async () => {
    const { sql, api } = await setup();

    const active = await value(
      addLearning(
        sql,
        api,
        maintainer("Raw SQL is fine in `migrations/`."),
        caps,
      ),
    );
    const pending = await value(
      addLearning(sql, api, developer("Prefer early returns."), caps),
    );

    expect(active).toMatchObject({
      state: "active",
      text: "Raw SQL is fine in `migrations/`.",
    });
    expect(pending).toMatchObject({ state: "pending" });
    expect(
      await value(acceptLearning(sql, api, pending.id, "maria", caps)),
    ).toMatchObject({
      id: pending.id,
      state: "active",
    });
    const [row] =
      await sql`select confirmed_by, confirmed_at from learning where id = ${pending.id}`;
    expect(row).toMatchObject({
      confirmed_by: "maria",
      confirmed_at: expect.any(Date),
    });
  });

  it("refuses to accept an id of another Project, an unknown one or one that is not pending", async () => {
    const { sql, api, other } = await setup();
    const elsewhere = await value(
      addLearning(sql, other, developer("rule"), caps),
    );
    const active = await value(addLearning(sql, api, maintainer("rule"), caps));

    expect(await acceptLearning(sql, api, elsewhere.id, "maria", caps)).toEqual(
      {
        ok: false,
        error: { kind: "unknown" },
      },
    );
    expect(await acceptLearning(sql, api, 999, "maria", caps)).toEqual({
      ok: false,
      error: { kind: "unknown" },
    });
    expect(await acceptLearning(sql, api, active.id, "maria", caps)).toEqual({
      ok: false,
      error: { kind: "not_pending", state: "active" },
    });
    expect(await forgetLearning(sql, api, elsewhere.id)).toEqual({
      ok: false,
      error: { kind: "unknown" },
    });
  });

  it("expires a pending Learning 30 days after creation when Learnings are read", async () => {
    const { sql, api } = await setup();
    const old = await value(addLearning(sql, api, developer("old"), caps));
    await sql`update learning set created_at = now() - interval '31 days' where id = ${old.id}`;

    expect(await acceptLearning(sql, api, old.id, "maria", caps)).toEqual({
      ok: false,
      error: { kind: "not_pending", state: "expired" },
    });
    expect(await listLearnings(sql, api)).toEqual([]);
  });

  it("forgets one Learning, resets the rest under one id and restores them", async () => {
    const { sql, api } = await setup();
    const a = await value(addLearning(sql, api, maintainer("a"), caps));
    const b = await value(addLearning(sql, api, developer("b"), caps));
    const c = await value(addLearning(sql, api, developer("c"), caps));
    expect(await value(forgetLearning(sql, api, a.id))).toMatchObject({
      state: "disabled",
    });

    const reset = await resetLearnings(sql, api);
    expect(reset).toEqual({ count: 2, resetId: expect.any(Number) });
    expect(await states(sql)).toEqual({
      [a.id]: "disabled",
      [b.id]: "disabled",
      [c.id]: "disabled",
    });

    await sql`update learning set created_at = now() - interval '31 days' where id = ${c.id}`;
    expect(await restoreReset(sql, reset.resetId, api.projectId, caps)).toEqual(
      {
        restored: 2,
        overCap: 0,
      },
    );
    expect(await states(sql)).toEqual({
      [a.id]: "disabled",
      [b.id]: "pending",
      [c.id]: "expired",
    });
    expect(await restoreReset(sql, reset.resetId, api.projectId, caps)).toEqual(
      {
        restored: 0,
        overCap: 0,
      },
    );
  });

  it("lists active and pending Learnings of the Project and its groups and marks stale ones", async () => {
    const { sql, api, ops } = await setup();
    const group = await value(
      addLearning(
        sql,
        { forgeInstanceId: 1, groupPath: "platform" },
        { ...maintainer("group rule"), source: "cli" },
        caps,
      ),
    );
    await value(
      addLearning(
        sql,
        { forgeInstanceId: 1, groupPath: "platform-ops" },
        { ...maintainer("ops rule"), source: "cli" },
        caps,
      ),
    );
    const stale = await value(addLearning(sql, api, maintainer("stale"), caps));
    await value(addLearning(sql, api, developer("pending"), caps));
    await sql`update learning set confirmed_at = now() - interval '91 days' where id = ${stale.id}`;

    const listed = await listLearnings(sql, api);

    expect(listed.map((l) => [l.text, l.state, l.scope, l.stale])).toEqual([
      ["group rule", "active", "group", false],
      ["stale", "active", "project", true],
      ["pending", "pending", "project", false],
    ]);
    expect((await listLearnings(sql, ops)).map((l) => l.text)).toEqual([
      "ops rule",
    ]);
    expect(group.scope).toBe("group");
    await sql`update learning set confirmed_at = now() - interval '91 days' where id = ${group.id}`;
    expect(
      (
        await listGroupLearnings(sql, {
          forgeInstanceId: 1,
          groupPath: "platform",
        })
      ).map((l) => l.stale),
    ).toEqual([true]);
    expect(
      (await listProjectLearnings(sql, api)).map((l) => [l.text, l.stale]),
    ).toEqual([
      ["stale", true],
      ["pending", false],
    ]);
  });

  it("enables and disables a Learning by id from the CLI", async () => {
    const { sql, api } = await setup();
    const a = await value(addLearning(sql, api, maintainer("a"), caps));

    expect(await setLearningState(sql, a.id, "disabled", caps)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await setLearningState(sql, a.id, "active", caps)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await setLearningState(sql, 999, "active", caps)).toEqual({
      ok: false,
      error: { kind: "unknown" },
    });
    expect(await states(sql)).toEqual({ [a.id]: "active" });
  });

  it("decides on the cap under the Project lock, so a concurrent disable and add cannot slip past it", async () => {
    const { sql, api } = await setup();
    const one = { ...caps, maxActive: 1 };
    const a = await value(addLearning(sql, api, maintainer("a"), one));

    let enabling: ReturnType<typeof setLearningState> | undefined;
    await sql.begin(async (tx) => {
      await tx`select id from project where id = ${api.projectId} for update`;
      await tx`update learning set state = 'disabled' where id = ${a.id}`;
      await tx`
        insert into learning (scope, forge_instance_id, project_id, text, state,
          source, author, confirmed_at)
        values ('project', ${api.forgeInstanceId}, ${api.projectId}, 'b',
          'active', 'cli', 'maria', now())`;
      enabling = setLearningState(sql, a.id, "active", one);
      for (let waited = 0; waited < 100; waited++) {
        const [blocked] = await tx<{ count: number }[]>`
          select count(*)::int as count from pg_locks where not granted`;
        if (blocked?.count) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });

    expect(await enabling).toEqual({
      ok: false,
      error: { kind: "cap", cap: "active", limit: 1 },
    });
    expect(Object.values(await states(sql))).toEqual(["disabled", "active"]);
  });

  it("checks the Project caps when it enables or restores a Learning, but not for a group", async () => {
    const { sql, api } = await setup();
    const added = [];
    for (const text of ["a", "b", "c"])
      added.push(await value(addLearning(sql, api, maintainer(text), caps)));
    const first = added[0]?.id ?? 0;
    await setLearningState(sql, first, "disabled", caps);
    await value(addLearning(sql, api, maintainer("d"), caps));

    expect(await setLearningState(sql, first, "active", caps)).toEqual({
      ok: false,
      error: { kind: "cap", cap: "active", limit: 3 },
    });

    const reset = await resetLearnings(sql, api);
    for (const text of ["e", "f"])
      await value(addLearning(sql, api, maintainer(text), caps));
    expect(await restoreReset(sql, reset.resetId, api.projectId, caps)).toEqual(
      {
        restored: 1,
        overCap: 2,
      },
    );
    expect(await restoreReset(sql, reset.resetId, api.projectId, caps)).toEqual(
      {
        restored: 0,
        overCap: 2,
      },
    );
    const group = await value(
      addLearning(
        sql,
        { forgeInstanceId: 1, groupPath: "platform" },
        { ...maintainer("group"), source: "cli" },
        caps,
      ),
    );
    await setLearningState(sql, group.id, "disabled", caps);
    expect(await setLearningState(sql, group.id, "active", caps)).toEqual({
      ok: true,
      value: undefined,
    });
  });
});

describe("learning caps", () => {
  it("refuses an active Learning past the count cap, group Learnings included, and past the byte cap", async () => {
    const { sql, api } = await setup();
    await value(
      addLearning(
        sql,
        { forgeInstanceId: 1, groupPath: "platform/backend" },
        { ...maintainer("g"), source: "cli" },
        caps,
      ),
    );
    await value(addLearning(sql, api, maintainer("a"), caps));
    await value(addLearning(sql, api, maintainer("b"), caps));

    expect(await addLearning(sql, api, maintainer("c"), caps)).toEqual({
      ok: false,
      error: { kind: "cap", cap: "active", limit: 3 },
    });
    const pending = await value(addLearning(sql, api, developer("d"), caps));
    expect(await acceptLearning(sql, api, pending.id, "maria", caps)).toEqual({
      ok: false,
      error: { kind: "cap", cap: "active", limit: 3 },
    });
    expect(
      await addLearning(sql, api, maintainer("x".repeat(20)), {
        ...caps,
        maxActive: 50,
        maxActiveBytes: 20,
      }),
    ).toEqual({
      ok: false,
      error: { kind: "cap", cap: "active bytes", limit: 20 },
    });
  });

  it("lets only one of two concurrent learn commands pass the last free slot", async () => {
    const { sql, api } = await setup();
    await value(addLearning(sql, api, maintainer("a"), caps));
    await value(addLearning(sql, api, maintainer("b"), caps));

    const results = await Promise.all([
      addLearning(sql, api, maintainer("c"), caps),
      addLearning(sql, api, maintainer("d"), caps),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, error: { kind: "cap", cap: "active", limit: 3 } },
    ]);
  });

  it("caps pending Learnings and drops a proposal at the cap; one proposal per Finding", async () => {
    const { sql, api, findingIds } = await setup();
    const [first = 0, second = 0] = findingIds;
    const proposal = (findingId: number) => ({
      text: `from ${findingId}`,
      active: false,
      source: "finding" as const,
      sourceFindingId: findingId,
      author: "crunch-bot",
    });

    const proposed = await value(
      proposeLearning(sql, api, proposal(first), caps),
    );
    const again = await value(
      proposeLearning(sql, api, { ...proposal(first), text: "other" }, caps),
    );
    expect(again).toEqual(proposed);
    await value(addLearning(sql, api, developer("p"), caps));

    expect(await proposeLearning(sql, api, proposal(second), caps)).toEqual({
      ok: false,
      error: { kind: "cap", cap: "pending", limit: 2 },
    });
    expect(await addLearning(sql, api, developer("q"), caps)).toEqual({
      ok: false,
      error: { kind: "cap", cap: "pending", limit: 2 },
    });
  });

  it("gives a Run group Learnings first, outermost first, then Project Learnings by oldest confirmation, up to the cap", async () => {
    const { sql, api } = await setup();
    const at = (
      forge: { forgeInstanceId: number; groupPath: string },
      text: string,
    ) =>
      value(
        addLearning(
          sql,
          forge,
          { ...maintainer(text), source: "cli" },
          { ...caps, maxActive: 50 },
        ),
      );
    const late = await value(
      addLearning(sql, api, maintainer("project late"), caps),
    );
    const early = await value(
      addLearning(sql, api, maintainer("project early"), caps),
    );
    await sql`update learning set confirmed_at = now() - interval '1 day' where id = ${early.id}`;
    await at({ forgeInstanceId: 1, groupPath: "platform/backend" }, "backend");
    await at({ forgeInstanceId: 1, groupPath: "platform" }, "platform");
    await at({ forgeInstanceId: 2, groupPath: "platform" }, "other forge");

    const used = await runLearnings(sql, api, caps);

    expect(used.learnings.map((l) => l.text)).toEqual([
      "platform",
      "backend",
      "project early",
    ]);
    expect(used.leftOut).toBe(1);
    expect(late.text).toBe("project late");
  });

  it("skips a Learning past the remaining bytes and takes the later ones that fit", async () => {
    const { sql, api } = await setup();
    const small = { ...caps, maxActiveBytes: 20 };
    await value(
      addLearning(
        sql,
        { forgeInstanceId: 1, groupPath: "platform" },
        { ...maintainer("a group rule far too long"), source: "cli" },
        small,
      ),
    );
    await value(addLearning(sql, api, maintainer("short"), caps));

    const used = await runLearnings(sql, api, small);

    expect(used.learnings.map((l) => l.text)).toEqual(["short"]);
    expect(used.leftOut).toBe(1);
  });

  it("follows a moved Project to its new group's Learnings", async () => {
    const { sql, api } = await setup();
    await value(
      addLearning(
        sql,
        { forgeInstanceId: 1, groupPath: "platform-ops" },
        { ...maintainer("ops"), source: "cli" },
        caps,
      ),
    );

    const moved = { ...api, projectPath: "platform-ops/api" };

    expect((await runLearnings(sql, api, caps)).learnings).toEqual([]);
    expect(
      (await runLearnings(sql, moved, caps)).learnings.map((l) => l.text),
    ).toEqual(["ops"]);
  });
});

describe("web changes bound to the owner they were authorized for", () => {
  it("refuses an edit or state change once the Learning moved to another owner", async () => {
    const { sql, api } = await setup();
    const rule = await value(addLearning(sql, api, maintainer("a"), caps));
    const asProject = { projectId: api.projectId };
    await value(promoteLearning(sql, rule.id, "platform", asProject));

    expect(await editLearning(sql, rule.id, "b", caps, asProject)).toEqual({
      ok: false,
      error: { kind: "unknown" },
    });
    expect(
      await setLearningState(sql, rule.id, "disabled", caps, asProject),
    ).toEqual({ ok: false, error: { kind: "unknown" } });
    expect(
      await editLearning(sql, rule.id, "b", caps, { groupPath: "platform" }),
    ).toMatchObject({ ok: true, value: { text: "b" } });
  });

  it("drops a promoted Learning from its old reset, and restores only the reset's Project", async () => {
    const { sql, api, other } = await setup();
    const promoted = await value(addLearning(sql, api, maintainer("a"), caps));
    const stays = await value(addLearning(sql, api, maintainer("b"), caps));
    const reset = await resetLearnings(sql, api);
    await setLearningState(sql, promoted.id, "active", caps);
    await value(promoteLearning(sql, promoted.id, "platform"));
    await setLearningState(sql, promoted.id, "disabled", caps);

    expect(
      await restoreReset(sql, reset.resetId, other.projectId, caps),
    ).toEqual({
      restored: 0,
      overCap: 0,
    });
    expect(await restoreReset(sql, reset.resetId, api.projectId, caps)).toEqual(
      {
        restored: 1,
        overCap: 0,
      },
    );
    expect(await states(sql)).toEqual({
      [promoted.id]: "disabled",
      [stays.id]: "active",
    });
  });
});
