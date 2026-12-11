import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  defaultBudgets,
  defaultLearningCaps,
  noteMarker,
} from "@crunch-it/core";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { createScheduler } from "../scheduling/scheduler.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { seedProject } from "../test-support/project.ts";
import { claimNoteEvent, type NoteTiming } from "./note-events.ts";
import { type NoteHost, startNoteWorker } from "./note-worker.ts";
import { processNote } from "./process-note.ts";

const recorded = JSON.parse(
  readFileSync(
    new URL(
      "../test-support/gitlab/fixtures/note-merge-request-individual.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const botUserId = 20;
const bot = "@project_1_bot_crunch_it";

const level = { guest: 10, developer: 30, maintainer: 40 } as const;
const mergeRequestAuthor = 17;

const timing: NoteTiming = {
  claimMs: 10_000,
  pollMs: 50,
  backoffMs: [50, 50],
  maxAttempts: 3,
};

const host: NoteHost = {
  forges: [],
  allowedContextRefs: [],
  webAllowed: false,
  webTools: [],
  prompts: {},
  approvalAllowed: false,
  budgets: defaultBudgets,
  learningsAllowed: false,
  learningCaps: defaultLearningCaps,
  commandOverrides: ["review.minSeverity"],
  replyMinRole: "developer",
};

type Note = { id: number; body: string; author: { id: number } };

/**
 * A GitLab for one merge request: member lookups by user id, and notes the
 * Bot User posts. `members` maps a user to an access level, or to a
 * response for a lookup that fails or never answers.
 */
function fakeGitlab(members: Record<number, number | "502" | "hang">) {
  const notes: Note[] = [];
  const json = (data: unknown, status = 200) => Response.json(data, { status });
  const send: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname.replace(
      "/api/v4/projects/8/",
      "",
    );
    const method = init?.method ?? "GET";
    const member = /^members\/all\/(\d+)$/.exec(path);
    if (member) {
      const found = members[Number(member[1])];
      if (found === "502") return new Response("bad gateway", { status: 502 });
      if (found === "hang")
        return new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          ),
        );
      return found === undefined
        ? json({ message: "404 Not found" }, 404)
        : json({ id: Number(member[1]), access_level: found });
    }
    if (method === "POST" && path.startsWith("merge_requests/1/")) {
      const { body } = JSON.parse(String(init?.body));
      const note = { id: 500 + notes.length, body, author: { id: botUserId } };
      notes.push(note);
      return json(note, 201);
    }
    if (method === "GET" && path === "merge_requests/1/notes")
      return json(notes);
    return json({ message: `unexpected ${method} ${path}` }, 404);
  };
  return { notes, send };
}

async function setup(members: Parameters<typeof fakeGitlab>[0]) {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 4, onnotice: () => {} });
  onTestFinished(() => sql.end());
  const { projectId } = await seedProject(sql, { botUserId });
  const [changeRequest] = await sql<{ id: string }[]>`
    insert into change_request (project_id, iid) values (${projectId}, 1)
    returning id`;
  const changeRequestId = Number(changeRequest?.id);
  const gitlab = fakeGitlab({
    [mergeRequestAuthor]: level.developer,
    ...members,
  });
  const deps = {
    sql,
    forge: { env: { BOT_TOKEN: "token" }, fetch: gitlab.send },
    scheduler: createScheduler(),
    host,
  };
  let delivery = 0;

  /** Stores a Note event as ingress does for a standalone comment by `authorId`. */
  async function comment(text: string, authorId: number) {
    const payload = structuredClone(recorded);
    delivery += 1;
    payload.user.id = authorId;
    payload.object_attributes.author_id = authorId;
    payload.object_attributes.id = 1000 + delivery;
    payload.object_attributes.note = text;
    payload.object_attributes.discussion_id = `discussion-${delivery}`;
    payload.merge_request.author_id = mergeRequestAuthor;
    await sql`
      insert into event (project_id, change_request_id, kind, payload, delivery_id)
      values (${projectId}, ${changeRequestId}, 'note', ${sql.json(payload)},
        ${`delivery-${delivery}`})`;
  }

  function worker(options: { owner?: string; host?: Partial<NoteHost> } = {}) {
    const started = startNoteWorker({
      ...deps,
      host: { ...host, ...options.host },
      owner: options.owner ?? "n1",
      timing,
    });
    onTestFinished(() => started.stop());
    return started;
  }

  async function events() {
    return sql<{ outcome: string | null; attempts: number }[]>`
      select outcome, attempts from event where kind = 'note' order by id`;
  }

  /** Waits until every stored Note event is processed. */
  async function processed() {
    await expect
      .poll(async () => (await events()).every((e) => e.outcome !== null), {
        timeout: 10_000,
      })
      .toBe(true);
    return events();
  }

  const paused = async () =>
    (
      await sql<{ paused: boolean }[]>`
        select paused from change_request where id = ${changeRequestId}`
    )[0]?.paused;

  const refusals = () =>
    gitlab.notes
      .filter((n) => noteMarker(n.body)?.startsWith("crunch-it:refusal:"))
      .map((n) => n.body);

  const runs = () =>
    sql`select id, kind, explicit, overrides, not_before, authorised_head_sha from run order by id`;

  return {
    sql,
    deps,
    changeRequestId,
    comment,
    worker,
    events,
    processed,
    paused,
    refusals,
    runs,
  };
}

describe("Note event processing", () => {
  it("fails a note whose Forge call keeps failing and processes the next note", async () => {
    const s = await setup({ 18: "502", 19: level.developer });
    await s.comment(`${bot} pause`, 18);
    await s.comment(`${bot} review`, 19);
    s.worker();

    expect(await s.processed()).toEqual([
      { outcome: "failed", attempts: 3 },
      { outcome: "command", attempts: 1 },
    ]);
    expect(await s.paused()).toBe(false);
    expect(await s.runs()).toHaveLength(1);
  });

  it("fails a note whose workers were killed three times and processes the next note", async () => {
    const s = await setup({ 18: level.developer });
    await s.comment(`${bot} pause`, 18);
    await s.comment(`${bot} review`, 18);
    const short = { ...timing, claimMs: 100 };
    for (const attempt of [1, 2, 3]) {
      const claim = await claimNoteEvent(s.sql, `dead-${attempt}`, short);
      expect(claim?.attempts).toBe(attempt);
      await sleep(150);
    }
    s.worker();

    expect((await s.processed()).map((e) => e.outcome)).toEqual([
      "failed",
      "command",
    ]);
    expect(await s.paused()).toBe(false);
  });

  it("lets a stale worker whose claim expired apply nothing", async () => {
    const s = await setup({ 18: level.developer });
    await s.comment(`${bot} pause`, 18);
    const stale = await claimNoteEvent(s.sql, "stale", {
      ...timing,
      claimMs: 100,
    });
    if (!stale) throw new Error("no claim");
    await sleep(150);
    s.worker();
    expect((await s.processed()).map((e) => e.outcome)).toEqual(["command"]);
    await s.sql`update change_request set paused = false`;

    const processed = await processNote(
      s.deps,
      stale,
      AbortSignal.timeout(10_000),
    );

    expect(processed).toEqual({ kind: "done" });
    expect(await s.paused()).toBe(false);
    expect(
      await s.sql`select outcome, attempts, claimed_by as "claimedBy" from event`,
    ).toEqual([{ outcome: "command", attempts: 2, claimedBy: "n1" }]);
  });

  it("hands a held note back on shutdown without using an attempt", async () => {
    const s = await setup({ 18: "hang" });
    await s.comment(`${bot} pause`, 18);
    const worker = s.worker();
    await expect
      .poll(async () => (await s.events())[0]?.attempts, { timeout: 10_000 })
      .toBe(1);

    await worker.stop();

    expect(
      await s.sql`
        select processed_at is null as "unprocessed", claimed_by as "claimedBy", attempts
        from event`,
    ).toEqual([{ unprocessed: true, claimedBy: null, attempts: 0 }]);
  });
});

describe("refused commands", () => {
  it("refuses an override the host does not allow and starts no Run", async () => {
    const s = await setup({ 18: level.developer });
    await s.comment(`${bot} review language=German`, 18);
    s.worker();

    expect((await s.processed()).map((e) => e.outcome)).toEqual(["refused"]);
    expect(s.refusals()).toEqual([
      expect.stringContaining("`language` cannot be overridden"),
    ]);
    expect(await s.runs()).toEqual([]);
  });

  it("lets a Guest's full review leave a queued review Run as it is", async () => {
    const s = await setup({ 18: level.guest });
    await s.sql.begin((tx) =>
      createScheduler({
        windowMs: { push: 600_000, reply: 0, command: 0 },
        maxWaitMs: 600_000,
      }).scheduleRun(tx, {
        changeRequestId: s.changeRequestId,
        kind: "review",
        window: "push",
        explicit: false,
      }),
    );
    const before = await s.runs();
    await s.comment(`${bot} full review`, 18);
    s.worker();

    expect((await s.processed()).map((e) => e.outcome)).toEqual(["refused"]);
    expect(await s.runs()).toEqual(before);
  });

  it("refuses a Learning command while the host does not allow Learnings", async () => {
    const s = await setup({ 18: level.maintainer });
    await s.comment(`${bot} learn A rule.`, 18);
    s.worker();

    expect((await s.processed()).map((e) => e.outcome)).toEqual(["refused"]);
    expect(s.refusals()).toEqual([
      expect.stringContaining("Learnings are disabled on this instance."),
    ]);
    const [stored] = await s.sql<{ count: number }[]>`
      select count(*)::int as count from learning`;
    expect(stored?.count).toBe(0);
  });
});
