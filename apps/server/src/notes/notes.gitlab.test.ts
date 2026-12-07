import { setTimeout as sleep } from "node:timers/promises";
import {
  findingMarker,
  noteMarker,
  renderNote,
  replyMarker,
  statusMarker,
} from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import type { GitlabNote } from "../forge/gitlab.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import { uniqueName } from "../test-support/gitlab/fixture.ts";
import {
  asBot,
  botDiscussions,
  changedFile,
  finding,
  gitlab,
  lines,
  push,
  runReview,
  settledRun,
  startRunWorker,
  submit,
} from "../test-support/gitlab/merge-request.ts";
import {
  accessLevel,
  human,
  type NotesSetup,
  noteHost,
  noteTiming,
  setUpNotes,
} from "../test-support/gitlab/notes.ts";
import { claimNoteEvent } from "./note-events.ts";
import { processNote } from "./process-note.ts";

const reviewReplies = [
  { toolCalls: [submit(finding({ message: "Line 9 looks wrong." }))] },
  { text: "Reviewed." },
  { text: "Walkthrough." },
];

async function botReplies(setup: NotesSetup, discussionId: string) {
  const discussion = await setup.discussion(discussionId);
  return discussion.notes.filter((n) => n.author.id === setup.bot.userId);
}

describe("a reply in a bot Thread", () => {
  it("gets an answer in the same Thread that can quote a file the Thread does not show", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    const { model } = await startRunWorker(setup, {
      replies: [
        ...reviewReplies,
        { toolCalls: [{ name: "read", args: { path: "README.md" } }] },
        { text: "The README names the project." },
      ],
    });
    setup.startNoteWorker();
    expect(await runReview(setup)).toEqual({ state: "completed", error: null });
    const [thread] = await botDiscussions(setup);
    if (!thread) throw new Error("no Finding thread");

    await setup.reply(developer, thread.id, "Why is that wrong?");
    await expect
      .poll(async () => (await botReplies(setup, thread.id)).length, {
        timeout: 90_000,
        interval: 500,
      })
      .toBe(2);
    expect(await settledRun(setup)).toEqual({
      state: "completed",
      error: null,
    });
    const [run] = await setup.sql<{ id: string; kind: string }[]>`
      select id, kind from run order by id desc limit 1`;
    expect(run?.kind).toBe("reply");
    const answer = (await botReplies(setup, thread.id))[1];
    expect(answer?.body).toContain("The README names the project.");
    expect(noteMarker(answer?.body ?? "")).toBe(
      replyMarker(Number(run?.id), thread.id),
    );
    const { messages } = (model.requests.at(-1)?.body ?? {
      messages: [],
    }) as { messages: { role: string; content: unknown }[] };
    const toolResults = JSON.stringify(
      messages.filter((m) => m.role === "tool"),
    );
    expect(toolResults).toContain(`# ${setup.project.path.split("/")[1]}`);
    expect(JSON.stringify(thread.notes)).not.toContain("README");
  });
});

async function botNotes(setup: NotesSetup) {
  const notes = await gitlab().api<GitlabNote[]>(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/notes?per_page=100`,
  );
  return notes.filter((n) => n.author.id === setup.bot.userId);
}

async function botThread(setup: NotesSetup, body = "A Finding.") {
  const created = await asBot(setup).createDiscussion(
    setup.project.id,
    setup.iid,
    body,
  );
  if (!created.ok) throw new Error(created.error);
  return created.value;
}

async function runCount(setup: NotesSetup) {
  const [row] = await setup.sql<{ count: number }[]>`
    select count(*)::int as count from run`;
  return row?.count ?? 0;
}

const mention = (setup: NotesSetup, text: string) =>
  `@${setup.bot.username} ${text}`;

describe("roles", () => {
  it("gives a user below Developer one short refusal for commands and nothing for a question or a reply", async () => {
    const setup = await setUpNotes();
    const reporter = await human(setup, accessLevel.reporter);
    const thread = await botThread(setup);
    setup.startNoteWorker();

    await setup.comment(reporter, mention(setup, "review"));
    await setup.comment(reporter, mention(setup, "full review"));
    await setup.comment(reporter, mention(setup, "why is line 9 changed?"));
    await setup.reply(reporter, thread.id, "Is this really a bug?");
    await expect
      .poll(async () => (await setup.processed()).length, { timeout: 60_000 })
      .toBe(4);

    expect((await setup.processed()).map((e) => e.outcome)).toEqual([
      "refused",
      "ignored",
      "ignored",
      "ignored",
    ]);
    const refusals = (await botNotes(setup)).filter((n) =>
      noteMarker(n.body)?.startsWith("crunch-it:refusal:"),
    );
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.body).toContain("at least the Developer role");
    expect(await runCount(setup)).toBe(0);
  });

  it("refuses a non-member's command instead of failing it", async () => {
    const setup = await setUpNotes();
    const outsider = await human(setup, null);
    setup.startNoteWorker();

    await setup.comment(outsider, mention(setup, "review"));
    await expect
      .poll(async () => (await setup.processed()).length, { timeout: 60_000 })
      .toBe(1);
    expect(await setup.processed()).toEqual([
      expect.objectContaining({ outcome: "refused" }),
    ]);
    expect(await runCount(setup)).toBe(0);
  });

  it("lets a Guest's full review leave a queued review Run as it is", async () => {
    const setup = await setUpNotes();
    const guest = await human(setup, accessLevel.guest);
    await setup.sql.begin((tx) =>
      createScheduler({
        windowMs: { push: 600_000, reply: 0, command: 0 },
        maxWaitMs: 600_000,
      }).scheduleRun(tx, {
        changeRequestId: setup.changeRequestId,
        kind: "review",
        window: "push",
        explicit: false,
      }),
    );
    const before = await setup.sql`
      select id, kind, explicit, overrides, not_before, authorised_head_sha from run`;
    setup.startNoteWorker();

    const note = await setup.comment(guest, mention(setup, "full review"));
    await setup.delivered(note.notes[0]?.id ?? 0);
    expect(await setup.processed()).toEqual([
      expect.objectContaining({ outcome: "refused" }),
    ]);
    expect(
      await setup.sql`
        select id, kind, explicit, overrides, not_before, authorised_head_sha from run`,
    ).toEqual(before);
  });
});

describe("talk between humans", () => {
  it("gets no interruption in a bot Thread", async () => {
    const setup = await setUpNotes();
    const alice = await human(setup, accessLevel.developer);
    const bob = await human(setup, accessLevel.developer);
    const thread = await botThread(setup);
    setup.startNoteWorker();

    await setup.reply(alice, thread.id, `@${bob.username} what do you think?`);
    await setup.reply(bob, thread.id, `Agreed, @${alice.username}.`);
    await expect
      .poll(async () => (await setup.processed()).length, { timeout: 60_000 })
      .toBe(2);
    expect((await setup.processed()).map((e) => e.outcome)).toEqual([
      "ignored",
      "ignored",
    ]);
    expect(await runCount(setup)).toBe(0);
  });
});

describe("commands", () => {
  it("runs a Full Review on `full review` even when nothing changed, with host-allowed overrides", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    const { model } = await startRunWorker(setup, {
      replies: [
        ...reviewReplies,
        {
          toolCalls: [
            submit(finding({ severity: "low", message: "A low one." })),
            submit(
              finding({
                severity: "high",
                startLine: 2,
                endLine: 2,
                message: "A high one.",
              }),
            ),
          ],
        },
        { text: "Reviewed again." },
        { text: "Walkthrough again." },
      ],
    });
    expect(await runReview(setup)).toEqual({ state: "completed", error: null });
    const requests = model.requests.length;
    setup.startNoteWorker();

    await setup.comment(
      developer,
      mention(setup, "full review review.minSeverity=high"),
    );
    await expect
      .poll(
        async () =>
          (
            await setup.sql<{ kind: string; state: string }[]>`
              select kind, state from run order by id desc limit 1`
          )[0],
        { timeout: 90_000, interval: 500 },
      )
      .toEqual({ kind: "full_review", state: "completed" });
    expect(model.requests.length).toBe(requests + 3);
    const messages = (await botDiscussions(setup)).map(
      (d) => d.notes[0]?.body ?? "",
    );
    expect(messages.some((m) => m.includes("A high one."))).toBe(true);
    expect(messages.some((m) => m.includes("A low one."))).toBe(false);
  });

  it("refuses an override the host does not allow", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    setup.startNoteWorker();

    await setup.comment(developer, mention(setup, "review language=German"));
    await expect
      .poll(async () => (await setup.processed()).length, { timeout: 60_000 })
      .toBe(1);
    const [refusal] = (await botNotes(setup)).filter((n) =>
      noteMarker(n.body)?.startsWith("crunch-it:refusal:"),
    );
    expect(refusal?.body).toContain("`language` cannot be overridden");
    expect(await runCount(setup)).toBe(0);
  });

  it("stops automatic Runs on `pause`, including one in retry_wait, until `resume`", async () => {
    const setup = await setUpNotes({ mergeRequestEvents: true });
    const developer = await human(setup, accessLevel.developer);
    const retrying = await setup.sql.begin((tx) =>
      createScheduler().scheduleRun(tx, {
        changeRequestId: setup.changeRequestId,
        kind: "review",
        window: "push",
        explicit: false,
      }),
    );
    await setup.sql`
      update run set state = 'retry_wait', attempt = 2,
        not_before = now() + interval '1 hour'`;
    setup.startNoteWorker();
    const stoppedByPause = async () =>
      setup.sql<{ state: string; stopReason: string | null }[]>`
        select state, stop_reason as "stopReason" from run
        where id <> ${retrying} order by id`;

    await setup.comment(developer, mention(setup, "pause"));
    await setup.processed();
    expect(
      await setup.sql`
        select state, stop_reason as "stopReason" from run where id = ${retrying}`,
    ).toEqual([{ state: "cancelled", stopReason: "paused" }]);

    await startRunWorker(setup, {
      replies: [{ text: "Reviewed." }, { text: "Walkthrough." }],
    });
    await push(setup, lines(changedFile.with(2, "paused push")));
    await expect
      .poll(async () => (await stoppedByPause()).at(-1), {
        timeout: 60_000,
        interval: 500,
      })
      .toEqual({ state: "skipped", stopReason: "paused" });
    for (const run of await stoppedByPause())
      expect(run.stopReason).toBe("paused");

    await setup.comment(developer, mention(setup, "resume"));
    await setup.processed();
    await push(setup, lines(changedFile.with(3, "resumed push")));
    await expect
      .poll(async () => (await stoppedByPause()).at(-1)?.state, {
        timeout: 90_000,
        interval: 500,
      })
      .toBe("completed");
  });
});

describe("a fork merge request", () => {
  it("skips a Developer's review with a notice when a push moved the head after the command", async () => {
    const setup = await setUpNotes({ mergeRequestEvents: true });
    const developer = await human(setup, accessLevel.developer);
    const namespace = await gitlab().createGroup(uniqueName("crunch-it-fork"));
    const fork = await gitlab().api<{ id: number }>(
      "POST",
      `projects/${setup.project.id}/fork`,
      { namespace_id: namespace.id, path: uniqueName("fork") },
    );
    await expect
      .poll(
        async () =>
          (
            await gitlab().api<{ import_status: string }>(
              "GET",
              `projects/${fork.id}`,
            )
          ).import_status,
        { timeout: 60_000, interval: 250 },
      )
      .toBe("finished");
    const branch = uniqueName("fork-change");
    const commit = (content: string, start?: boolean) =>
      gitlab().api("POST", `projects/${fork.id}/repository/commits`, {
        branch,
        ...(start && { start_branch: setup.project.defaultBranch }),
        commit_message: "fork change",
        actions: [{ action: "update", file_path: "src/app.ts", content }],
      });
    await commit(lines(changedFile), true);
    const mr = await gitlab().api<{ iid: number; sha: string }>(
      "POST",
      `projects/${fork.id}/merge_requests`,
      {
        source_branch: branch,
        target_branch: setup.project.defaultBranch,
        target_project_id: setup.project.id,
        title: "Fork change",
      },
    );
    setup.startNoteWorker();

    const command = await developer.api<{ id: number }>(
      "POST",
      `projects/${setup.project.id}/merge_requests/${mr.iid}/notes`,
      { body: mention(setup, "review") },
    );
    await setup.delivered(command.id);
    await setup.processed();
    const [queued] = await setup.sql<
      { authorised: string; changeRequestId: string }[]
    >`
      select r.authorised_head_sha as authorised, r.change_request_id as "changeRequestId"
      from run r join change_request cr on cr.id = r.change_request_id
      where cr.iid = ${mr.iid} and r.explicit`;
    expect(queued?.authorised).toBe(mr.sha);
    expect(
      await setup.sql`
        select is_fork as "isFork" from change_request where id = ${queued?.changeRequestId ?? 0}`,
    ).toEqual([{ isFork: true }]);

    await commit(lines(changedFile.with(2, "pushed after the command")));
    await expect
      .poll(
        async () =>
          (
            await gitlab().api<{ sha: string }>(
              "GET",
              `projects/${setup.project.id}/merge_requests/${mr.iid}`,
            )
          ).sha,
        { timeout: 30_000, interval: 250 },
      )
      .not.toBe(mr.sha);
    await sleep(2000);
    await startRunWorker(setup, { replies: [] });
    await expect
      .poll(
        async () =>
          await setup.sql`
            select state, stop_reason as "stopReason", authorised_head_sha is not null as authorised
            from run where change_request_id = ${queued?.changeRequestId ?? 0} order by id`,
        { timeout: 60_000, interval: 500 },
      )
      .toEqual([
        {
          state: "skipped",
          stopReason: "authorised_head_moved",
          authorised: true,
        },
      ]);
    const notes = await gitlab().api<GitlabNote[]>(
      "GET",
      `projects/${setup.project.id}/merge_requests/${mr.iid}/notes?per_page=100`,
    );
    const status = notes.find(
      (n) =>
        n.author.id === setup.bot.userId && noteMarker(n.body) === statusMarker,
    );
    expect(status?.body).toContain("need a new command");
  });
});

describe("coalesced replies", () => {
  it("answers two replies and a question each in its own discussion, and a reply during the Run gets a second Run", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    const first = await botThread(setup, "First Finding.");
    const second = await botThread(setup, "Second Finding.");
    await startRunWorker(setup, {
      replies: [
        { text: "Answer one.", delayMs: 6000 },
        { text: "Answer two." },
        { text: "Answer three." },
        { text: "Answer four." },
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
    expect(usage).toEqual([
      { runId: one, role: "summary" },
      { runId: one, role: "summary" },
      { runId: one, role: "summary" },
      { runId: two, role: "summary" },
    ]);
  });

  it("answers a standalone comment once, also when the Run is resumed", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    await startRunWorker(setup, { replies: [{ text: "It changes lines." }] });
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
    await startRunWorker(setup, { replies: [{ text: "Answered once." }] });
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
