import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "../db/migrate.ts";
import { gitlabClient } from "../forge/gitlab.ts";
import { createTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import {
  clearTriggersAfter,
  clearTriggersWorking,
  markTriggersWorking,
} from "./trigger-reactions.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const botUserId = 20;
const humanId = 18;

/** Award emoji on notes, as GitLab answers them: 404 for a second identical award. */
function fakeGitlab() {
  const awards = new Map<
    number,
    { id: number; name: string; user: { id: number } }[]
  >();
  awards.set(501, [{ id: 1, name: "eyes", user: { id: humanId } }]);
  let next = 100;
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json" },
    });
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const match = /\/notes\/(\d+)\/award_emoji(?:\/(\d+))?$/.exec(url.pathname);
    if (!match) return json({}, 404);
    const noteId = Number(match[1]);
    const list = awards.get(noteId) ?? [];
    awards.set(noteId, list);
    if (method === "POST") {
      const { name } = JSON.parse(String(init?.body));
      if (list.some((a) => a.name === name && a.user.id === botUserId))
        return json(
          { message: "404 Award Emoji Name has already been taken" },
          404,
        );
      const award = { id: next++, name, user: { id: botUserId } };
      list.push(award);
      return json(award, 201);
    }
    if (method === "DELETE") {
      const index = list.findIndex((a) => a.id === Number(match[2]));
      if (index < 0) return json({}, 404);
      list.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    return json(list);
  };
  return { awards, send };
}

async function setup() {
  const databaseUrl = await createTestDatabase();
  const migrated = await migrateDatabase(databaseUrl);
  if (!migrated.ok) throw new Error(migrated.error);
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  cleanups.push(() => sql.end());
  const { projectId } = await seedProject(sql, { botUserId });
  const [cr] = await sql<{ id: string }[]>`
    insert into change_request (project_id, iid, state) values (${projectId}, 7, 'opened')
    returning id`;
  const [run] = await sql<{ id: string }[]>`
    insert into run (change_request_id, kind, state, not_before, max_wait_at)
    values (${cr?.id ?? 0}, 'review', 'running', now(), now()) returning id`;
  const runId = Number(run?.id);
  for (const [noteId, kind] of [
    [500, "command"],
    [501, "question"],
  ] as const) {
    const [event] = await sql<{ id: string }[]>`
      insert into event (project_id, change_request_id, kind, payload, delivery_id)
      values (${projectId}, ${cr?.id ?? 0}, 'note', '{}', ${`d-${noteId}`}) returning id`;
    await sql`
      insert into run_trigger (run_id, event_id, discussion_id, note_id, kind)
      values (${runId}, ${event?.id ?? 0}, 'disc', ${noteId}, ${kind})`;
  }
  const gitlab = fakeGitlab();
  const target = {
    forge: gitlabClient("https://gitlab.example.com", "t", {
      fetch: gitlab.send,
    }),
    projectId: 8,
    iid: 7,
    botUserId,
  };
  return { sql, runId, changeRequestId: Number(cr?.id), gitlab, target };
}

const names = (gitlab: ReturnType<typeof fakeGitlab>, noteId: number) =>
  (gitlab.awards.get(noteId) ?? []).map((a) => `${a.user.id}:${a.name}`);

describe("trigger reactions", () => {
  it("puts 👀 on the notes that asked for the Run and takes only the bot's off again", async () => {
    const s = await setup();

    await markTriggersWorking(s.sql, s.target, s.runId);
    await markTriggersWorking(s.sql, s.target, s.runId);
    expect(names(s.gitlab, 500)).toEqual([`${botUserId}:eyes`]);
    expect(names(s.gitlab, 501)).toEqual([
      `${humanId}:eyes`,
      `${botUserId}:eyes`,
    ]);

    await clearTriggersWorking(s.sql, s.target, s.runId);
    expect(names(s.gitlab, 500)).toEqual([]);
    expect(names(s.gitlab, 501)).toEqual([`${humanId}:eyes`]);
  });

  it("never throws when GitLab answers an unreadable body", async () => {
    const s = await setup();
    const truncated: typeof fetch = async () =>
      new Response('{"id":', {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const target = {
      ...s.target,
      forge: gitlabClient("https://gitlab.example.com", "t", {
        fetch: truncated,
      }),
    };

    await expect(
      markTriggersWorking(s.sql, target, s.runId),
    ).resolves.toBeUndefined();
    await expect(
      clearTriggersWorking(s.sql, target, s.runId),
    ).resolves.toBeUndefined();
  });

  it("clears after an attempt through its own Forge context, and never throws when it cannot open one", async () => {
    const s = await setup();
    await markTriggersWorking(s.sql, s.target, s.runId);
    const run = { id: s.runId, changeRequestId: s.changeRequestId };
    const forge = { env: { BOT_TOKEN: "t" }, fetch: s.gitlab.send };

    await clearTriggersAfter(s.sql, forge, run, new AbortController().signal);
    expect(names(s.gitlab, 500)).toEqual([]);

    await markTriggersWorking(s.sql, s.target, s.runId);
    const unreachable = postgres("postgres://127.0.0.1:1/none", {
      max: 1,
      connect_timeout: 1,
      onnotice: () => {},
    });
    cleanups.push(() => unreachable.end());
    await expect(
      clearTriggersAfter(unreachable, forge, run, new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(names(s.gitlab, 500)).toEqual([`${botUserId}:eyes`]);
  });
});
