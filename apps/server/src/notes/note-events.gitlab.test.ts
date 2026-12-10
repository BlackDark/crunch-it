import { setTimeout as sleep } from "node:timers/promises";
import {
  findingMarker,
  noteMarker,
  renderNote,
  replyMarker,
} from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import { createScheduler } from "../scheduling/scheduler.ts";
import {
  answered,
  settledRun,
  startRunWorker,
} from "../test-support/gitlab/merge-request.ts";
import {
  accessLevel,
  botReplies,
  botThread,
  human,
  mention,
  type NotesSetup,
  noteHost,
  noteTiming,
  runCount,
  setUpNotes,
} from "../test-support/gitlab/notes.ts";
import { claimNoteEvent } from "./note-events.ts";
import { processNote } from "./process-note.ts";

describe("coalesced replies", () => {
  it("answers two replies and a question each in its own discussion, and a reply during the Run gets a second Run", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    const first = await botThread(setup, "First Finding.");
    const second = await botThread(setup, "Second Finding.");
    await startRunWorker(setup, {
      replies: [
        ...answered("Answer one.", 6000),
        ...answered("Answer two."),
        ...answered("Answer three."),
        ...answered("Answer four."),
      ],
    });
    setup.startNoteWorker();

    await setup.reply(developer, first.id, "Why?");
    await setup.reply(developer, second.id, "Really?");
    const question = await setup.comment(
      developer,
      mention(setup, "what does this change do?"),
    );
    await expect
      .poll(
        async () =>
          (await setup.sql<{ state: string }[]>`select state from run`)[0]
            ?.state,
        { timeout: 60_000, interval: 200 },
      )
      .toBe("running");
    await setup.reply(developer, first.id, "And one more thing?");
    await expect
      .poll(
        async () => await setup.sql`select kind, state from run order by id`,
        { timeout: 90_000, interval: 500 },
      )
      .toEqual([
        { kind: "reply", state: "completed" },
        { kind: "reply", state: "completed" },
      ]);

    const runs = await setup.sql<{ id: string; triggers: number }[]>`
      select r.id, count(t.id)::int as triggers
      from run r join run_trigger t on t.run_id = r.id group by r.id order by r.id`;
    expect(runs.map((r) => r.triggers)).toEqual([3, 1]);
    const [one, two] = runs.map((r) => Number(r.id));
    const answers = async (discussionId: string) =>
      (await botReplies(setup, discussionId)).map((n) => ({
        text: n.body.split("\n")[0],
        marker: noteMarker(n.body),
      }));
    expect(await answers(first.id)).toEqual([
      { text: "First Finding.", marker: undefined },
      { text: "Answer one.", marker: replyMarker(one ?? 0, first.id) },
      { text: "Answer four.", marker: replyMarker(two ?? 0, first.id) },
    ]);
    expect((await answers(second.id)).at(-1)).toEqual({
      text: "Answer two.",
      marker: replyMarker(one ?? 0, second.id),
    });
    expect(await answers(question.id)).toEqual([
      { text: "Answer three.", marker: replyMarker(one ?? 0, question.id) },
    ]);
    const usage = await setup.sql`
      select run_id::int as "runId", role from model_call order by id`;
    // Each answer is two model calls: submit_reply, then the closing turn.
    expect(usage).toEqual([
      ...Array(6).fill({ runId: one, role: "summary" }),
      ...Array(2).fill({ runId: two, role: "summary" }),
    ]);
  });

  it("answers a standalone comment once, also when the Run is resumed", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    await startRunWorker(setup, { replies: answered("It changes lines.") });
    setup.startNoteWorker();

    const question = await setup.comment(
      developer,
      mention(setup, "what does this change?"),
    );
    expect(await settledRunWhenAny(setup)).toEqual({
      state: "completed",
      error: null,
    });
    await setup.sql`
      update run set state = 'publishing', publish_attempts = 1, finished_at = null`;
    await setup.sql`
      update change_request set lease_owner = 'killed-pod',
        lease_expires_at = now() - interval '1 second'`;
    await expect
      .poll(
        async () =>
          (
            await setup.sql<{ state: string; publishAttempts: number }[]>`
            select state, publish_attempts as "publishAttempts" from run`
          )[0],
        { timeout: 60_000, interval: 250 },
      )
      .toEqual({ state: "completed", publishAttempts: 2 });
    const replies = await botReplies(setup, question.id);
    expect(replies.map((n) => n.body.split("\n")[0])).toEqual([
      "It changes lines.",
    ]);
  });
});

async function settledRunWhenAny(setup: NotesSetup) {
  await expect
    .poll(async () => runCount(setup), { timeout: 60_000, interval: 250 })
    .toBeGreaterThan(0);
  return settledRun(setup);
}

describe("Note event processing", () => {
  it("fails a note whose Forge call keeps failing and processes the next note", async () => {
    const setup = await setUpNotes();
    const broken = await human(setup, accessLevel.developer);
    const developer = await human(setup, accessLevel.developer);
    setup.startNoteWorker({
      fetch: async (input, init) =>
        String(input).includes(`/members/all/${broken.id}`)
          ? new Response("bad gateway", { status: 502 })
          : fetch(input, init),
    });

    await setup.comment(broken, mention(setup, "pause"));
    await setup.comment(developer, mention(setup, "review"));
    expect(
      await setup.sql`select outcome, attempts from event where kind = 'note' order by id`.then(
        async () => {
          await setup.processed();
          return setup.sql`select outcome, attempts from event where kind = 'note' order by id`;
        },
      ),
    ).toEqual([
      { outcome: "failed", attempts: 3 },
      { outcome: "command", attempts: 1 },
    ]);
    expect(
      await setup.sql`select paused from change_request where id = ${setup.changeRequestId}`,
    ).toEqual([{ paused: false }]);
    expect(await runCount(setup)).toBe(1);
  });

  it("fails a note whose workers were killed three times and processes the next note", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    await setup.comment(developer, mention(setup, "pause"));
    await setup.comment(developer, mention(setup, "review"));
    const short = { ...noteTiming, claimMs: 100 };
    for (const pod of ["dead-1", "dead-2", "dead-3"]) {
      const claim = await claimNoteEvent(setup.sql, pod, short);
      expect(claim?.attempts).toBe(Number(pod.slice(-1)));
      await sleep(200);
    }
    setup.startNoteWorker();

    expect((await setup.processed()).map((e) => e.outcome)).toEqual([
      "failed",
      "command",
    ]);
    expect(
      await setup.sql`select paused from change_request where id = ${setup.changeRequestId}`,
    ).toEqual([{ paused: false }]);
  });

  it("lets a stale worker whose claim expired apply nothing", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    await setup.comment(developer, mention(setup, "pause"));
    const stale = await claimNoteEvent(setup.sql, "stale", {
      ...noteTiming,
      claimMs: 100,
    });
    if (!stale) throw new Error("no claim");
    await sleep(200);
    setup.startNoteWorker();
    expect((await setup.processed()).map((e) => e.outcome)).toEqual([
      "command",
    ]);
    await setup.sql`update change_request set paused = false`;

    const processed = await processNote(
      {
        sql: setup.sql,
        forge: { env: { BOT_TOKEN: setup.bot.token } },
        scheduler: createScheduler(),
        host: noteHost,
      },
      stale,
      AbortSignal.timeout(30_000),
    );
    expect(processed).toEqual({ kind: "done" });
    expect(
      await setup.sql`select paused from change_request where id = ${setup.changeRequestId}`,
    ).toEqual([{ paused: false }]);
    expect(
      await setup.sql`select outcome, attempts, claimed_by as "claimedBy" from event
        where kind = 'note'`,
    ).toEqual([{ outcome: "command", attempts: 2, claimedBy: "n1" }]);
  });

  it("acts once on a note two workers were woken for, and answers a reply that arrived before the readback", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    const thread = await botThread(
      setup,
      renderNote({
        segments: ["Published, not read back yet."],
        marker: findingMarker("999"),
      }),
    );
    await startRunWorker(setup, { replies: answered("Answered once.") });
    setup.startNoteWorker({ owner: "n1" });
    setup.startNoteWorker({ owner: "n2" });

    await setup.reply(developer, thread.id, "Is this right?");
    expect(await settledRunWhenAny(setup)).toEqual({
      state: "completed",
      error: null,
    });
    expect(await setup.sql`select outcome, attempts from event`).toEqual([
      { outcome: "scheduled", attempts: 1 },
    ]);
    expect(await runCount(setup)).toBe(1);
    expect(
      (await botReplies(setup, thread.id)).map((n) => n.body.split("\n")[0]),
    ).toEqual(["Published, not read back yet.", "Answered once."]);
  });
});

describe("shutdown", () => {
  it("hands a held note back without using an attempt", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    let reached: () => void = () => {};
    const memberLookup = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const worker = setup.startNoteWorker({
      fetch: (input, init) => {
        if (!String(input).includes("/members/all/")) return fetch(input, init);
        reached();
        return new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          ),
        );
      },
    });

    await setup.comment(developer, mention(setup, "pause"));
    await memberLookup;
    await worker.stop();
    expect(
      await setup.sql`
        select processed_at is null as "unprocessed", claimed_by as "claimedBy", attempts
        from event where kind = 'note'`,
    ).toEqual([{ unprocessed: true, claimedBy: null, attempts: 0 }]);
  });
});
