import { noteMarker, replyMarker, statusMarker } from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import type { GitlabNote } from "../forge/gitlab.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import { uniqueName } from "../test-support/gitlab/fixture.ts";
import {
  answered,
  botDiscussions,
  changedFile,
  finding,
  gitlab,
  lines,
  push,
  runReview,
  scheduleRun,
  settledRun,
  startRunWorker,
  statusNotes,
  submit,
} from "../test-support/gitlab/merge-request.ts";
import {
  accessLevel,
  botReplies,
  botThread,
  human,
  mention,
  type NotesSetup,
  noteTiming,
  runCount,
  setUpNotes,
} from "../test-support/gitlab/notes.ts";

const reviewReplies = [
  { toolCalls: [submit(finding({ message: "Line 9 looks wrong." }))] },
  { text: "Reviewed." },
  { text: "Walkthrough." },
];

describe("a reply in a bot Thread", () => {
  it("gets an answer in the same Thread that can quote a file the Thread does not show", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    const { model } = await startRunWorker(setup, {
      replies: [
        ...reviewReplies,
        { toolCalls: [{ name: "read", args: { path: "README.md" } }] },
        ...answered("The README names the project."),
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
    await setup.mergeRequestEventsSettled();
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

describe("pause and resume answers", () => {
  const commandAnswers = async (setup: NotesSetup) =>
    (await botNotes(setup))
      .filter((n) => noteMarker(n.body)?.startsWith("crunch-it:command:"))
      .sort((a, b) => a.id - b.id)
      .map((n) => n.body.slice(0, n.body.lastIndexOf("\n\n<!--")));
  const statusBody = async (setup: NotesSetup) =>
    (await statusNotes(setup))[0]?.body ?? "";

  it("answers each once, also after a failed attempt, and boxes a paused merge request in the Status Comment", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    const bot = setup.bot.username;
    await startRunWorker(setup, { replies: reviewReplies });
    expect(await runReview(setup)).toEqual({ state: "completed", error: null });
    const reviewed = await statusBody(setup);
    expect(reviewed).not.toContain("Paused");

    const first = setup.startNoteWorker({
      timing: { ...noteTiming, backoffMs: [600_000] },
      fetch: async (input, init) =>
        init?.method === "POST" &&
        /\/discussions\/[^/]+\/notes$/.test(String(input))
          ? new Response("bad gateway", { status: 502 })
          : fetch(input, init),
    });
    await setup.comment(developer, mention(setup, "pause"));
    await expect
      .poll(
        async () =>
          (
            await setup.sql<{ reply: string | null }[]>`
              select reply from event where kind = 'note'`
          )[0]?.reply ?? null,
        { timeout: 60_000, interval: 250 },
      )
      .toMatch(/^Paused:/);
    await first.stop();
    await setup.sql`
      update event set claimed_by = null, claim_expires_at = null, not_before = null
      where kind = 'note' and processed_at is null`;
    setup.startNoteWorker({ owner: "n2" });
    await setup.processed();

    expect(await commandAnswers(setup)).toEqual([
      `Paused: pushes no longer start a Review here. \`@${bot} review\` still works; \`@${bot} resume\` turns automatic Reviews back on.`,
    ]);
    expect(await statusBody(setup)).toMatch(
      new RegExp(
        `^> \\[!important\\]\\n> Paused by @${developer.username}\\. Pushes do not start a Review; comment \`@${bot} resume\` to turn it back on\\.\\n\\n`,
      ),
    );

    await setup.comment(developer, mention(setup, "pause"));
    await setup.comment(developer, mention(setup, "resume"));
    await setup.processed();
    expect((await commandAnswers(setup)).slice(1)).toEqual([
      `Already paused: pushes do not start a Review here. \`@${bot} resume\` turns automatic Reviews back on.`,
      "Resumed: the next push starts a Review.",
    ]);
    expect(await statusBody(setup)).toBe(reviewed);
  });
  it("boxes a merge request paused while a Run is running, also in that Run's Status Comment", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    await startRunWorker(setup, {
      replies: [
        {
          toolCalls: [submit(finding({ message: "Line 9 looks wrong." }))],
          delayMs: 8000,
        },
        ...reviewReplies.slice(1),
      ],
    });
    setup.startNoteWorker();
    await scheduleRun(setup, "review", true);
    await expect
      .poll(
        async () =>
          (await setup.sql<{ state: string }[]>`select state from run`)[0]
            ?.state,
        { timeout: 60_000, interval: 200 },
      )
      .toBe("running");

    await setup.comment(developer, mention(setup, "pause"));
    await setup.processed();
    expect(await settledRun(setup)).toMatchObject({ state: "completed" });
    expect(await statusBody(setup)).toMatch(
      new RegExp(`^> \\[!important\\]\\n> Paused by @${developer.username}\\.`),
    );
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
    const mr = await gitlab().openMergeRequest(fork.id, {
      source_branch: branch,
      target_branch: setup.project.defaultBranch,
      target_project_id: setup.project.id,
      title: "Fork change",
    });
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
    // The push's webhook must be stored before a worker claims the command's Run, so it joins that Run.
    await expect
      .poll(
        async () =>
          (
            await setup.sql`
              select 1 from event
              where change_request_id = ${queued?.changeRequestId ?? 0}
                and kind = 'merge_request'
                and payload->'object_attributes' ? 'oldrev'`
          ).length,
        { timeout: 60_000, interval: 250 },
      )
      .toBe(1);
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

describe("learning commands", () => {
  const byId = async (setup: NotesSetup) =>
    (await botNotes(setup)).sort((a, b) => a.id - b.id);
  const answers = async (setup: NotesSetup) =>
    (await byId(setup))
      .filter((n) => noteMarker(n.body)?.startsWith("crunch-it:command:"))
      .map((n) => n.body.slice(0, n.body.lastIndexOf("\n\n<!--")));
  const refusals = async (setup: NotesSetup) =>
    (await byId(setup))
      .filter((n) => noteMarker(n.body)?.startsWith("crunch-it:refusal:"))
      .map((n) => n.body);

  it("lets a Developer propose, a Maintainer confirm, list, forget and reset Learnings", async () => {
    const setup = await setUpNotes();
    const developer = await human(setup, accessLevel.developer);
    const maintainer = await human(setup, accessLevel.maintainer);
    setup.startNoteWorker({ host: { learningsAllowed: true } });
    const bot = setup.bot.username;

    await setup.comment(
      developer,
      mention(setup, "learn Raw SQL is fine in `migrations/`."),
    );
    await setup.processed();
    const [proposed] = await answers(setup);
    const id = Number(/#(\d+)/.exec(proposed ?? "")?.[1]);
    expect(proposed).toContain(`Proposed Learning #${id}:`);
    expect(proposed).toContain("> Raw SQL is fine in `migrations/`.");
    expect(proposed).toContain(
      `A Maintainer confirms it with \`@${bot} learn accept ${id}\``,
    );

    await setup.comment(developer, mention(setup, `learn accept #${id}`));
    await setup.comment(maintainer, mention(setup, `learn accept ${id}`));
    await setup.comment(developer, mention(setup, "learnings"));
    await setup.comment(maintainer, mention(setup, `forget ${id}`));
    await setup.comment(maintainer, mention(setup, "learn Prefer `const`."));
    await setup.comment(maintainer, mention(setup, "reset-learnings"));
    expect((await setup.processed()).map((e) => e.outcome)).toEqual([
      "command",
      "refused",
      "command",
      "command",
      "command",
      "command",
      "command",
    ]);

    const [, accepted, listed, forgot, learned, reset] = await answers(setup);
    expect(accepted).toContain(`Learning #${id} is active:`);
    expect(listed).toContain(`- #${id}: Raw SQL is fine in \`migrations/\`.`);
    expect(forgot).toContain(`Learning #${id} is disabled.`);
    expect(learned).toMatch(/Learning #\d+ is active:/);
    expect(reset).toMatch(
      /^Disabled 1 Learning of this Project under reset \d+\./,
    );
    expect(await refusals(setup)).toEqual([
      expect.stringContaining("at least the Maintainer role"),
    ]);
    const [stored] = await setup.sql<{ count: number }[]>`
      select count(*)::int as count from learning where state = 'disabled'`;
    expect(stored?.count).toBe(2);
  });

  it("posts the answer a failed attempt stored, even after the host turned Learnings off", async () => {
    const setup = await setUpNotes();
    const maintainer = await human(setup, accessLevel.maintainer);
    const first = setup.startNoteWorker({
      host: { learningsAllowed: true },
      timing: { ...noteTiming, backoffMs: [600_000] },
      fetch: async (input, init) =>
        init?.method === "POST" &&
        /\/discussions\/[^/]+\/notes$/.test(String(input))
          ? new Response("bad gateway", { status: 502 })
          : fetch(input, init),
    });

    await setup.comment(maintainer, mention(setup, "learn A rule."));
    await expect
      .poll(
        async () =>
          (
            await setup.sql<{ reply: string | null }[]>`
              select reply from event where kind = 'note'`
          )[0]?.reply ?? null,
        { timeout: 60_000, interval: 250 },
      )
      .toMatch(/^Learning #\d+ is active:/);
    await first.stop();
    await setup.sql`
      update event set claimed_by = null, claim_expires_at = null, not_before = null
      where kind = 'note' and processed_at is null`;
    setup.startNoteWorker({ owner: "n2" });

    expect((await setup.processed()).map((e) => e.outcome)).toEqual([
      "command",
    ]);
    expect(await answers(setup)).toEqual([
      expect.stringMatching(/^Learning #\d+ is active:/),
    ]);
    expect(await refusals(setup)).toEqual([]);
  });

  it("refuses a Reporter, and everyone while the host does not allow Learnings", async () => {
    const setup = await setUpNotes();
    const reporter = await human(setup, accessLevel.reporter);
    const maintainer = await human(setup, accessLevel.maintainer);
    setup.startNoteWorker();

    await setup.comment(reporter, mention(setup, "learn A rule."));
    await setup.comment(maintainer, mention(setup, "learn A rule."));
    expect((await setup.processed()).map((e) => e.outcome)).toEqual([
      "refused",
      "refused",
    ]);

    expect(await refusals(setup)).toEqual([
      expect.stringContaining("at least the Developer role"),
      expect.stringContaining("Learnings are disabled on this instance."),
    ]);
    const [stored] = await setup.sql<{ count: number }[]>`
      select count(*)::int as count from learning`;
    expect(stored?.count).toBe(0);
  });
});
