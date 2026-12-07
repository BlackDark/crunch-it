import { inject, it } from "vitest";
import { gitlabAdmin } from "../../apps/server/src/test-support/gitlab/fixture.ts";
import {
  accessLevel,
  addMember,
  client,
  commitFiles,
  createHuman,
  type Delivery,
  hookRecorder,
  type MergeRequest,
  ok,
  openMergeRequest,
  type Payload,
  record,
  type Sanitiser,
  saveFixture,
  settled,
  summarise,
  uniqueName,
  wait,
} from "./lib.ts";

const file = "webhooks";
const lines = (n: number, tag = "") =>
  `${Array.from({ length: n }, (_, i) => `const line${i + 1} = ${i + 1};${tag}`).join("\n")}\n`;

it("records merge request and note webhooks", async () => {
  const admin = gitlabAdmin();
  const group = await admin.createGroup(uniqueName("acme"));
  const project = await admin.createProject(group.id, uniqueName("app"));
  const alice = await createHuman(admin, "alice");
  const bob = await createHuman(admin, "bob");
  await addMember(admin, project.id, alice.id, accessLevel.developer);
  await addMember(admin, project.id, bob.id, accessLevel.developer);
  const bot = await admin.createProjectAccessToken(
    project.id,
    accessLevel.developer,
  );
  const hooks = await hookRecorder(admin, project);
  const asAlice = client(alice.token);
  const asBob = client(bob.token);
  const asBot = client(bot.token);
  const asRoot = client(inject("gitlabRootToken"));
  const p = `projects/${project.id}`;

  const sanitiser: Sanitiser = [
    [inject("gitlabUrl"), "https://gitlab.example.com"],
    ["git@127.0.0.1:", "git@gitlab.example.com:"],
    [bot.username, "project_1_bot_crunch_it"],
    [group.full_path, "acme"],
    [project.path.split("/")[1] as string, "app"],
    [alice.username, "alice"],
    [bob.username, "bob"],
    [/change-[0-9a-f]{8}/g, "feature"],
    [/bot-[0-9a-f]{8}/g, "crunch-it-bot"],
  ];

  async function step(
    name: string,
    action: () => Promise<unknown>,
    wanted: (hook: Delivery) => boolean,
    fixture?: string,
    timeoutMs = 60_000,
  ) {
    await action();
    const collected = await hooks.collect(
      (all) => all.some(wanted),
      3000,
      timeoutMs,
    );
    await record(file, name, summarise(collected));
    const match = collected.find(wanted);
    if (match && fixture) await saveFixture(fixture, match, sanitiser);
    return { match, collected };
  }

  async function saveOther(
    collected: Delivery[],
    wanted: (hook: Delivery) => boolean,
    fixture: string,
  ) {
    const match = collected.find(wanted);
    if (match) await saveFixture(fixture, match, sanitiser);
  }

  const mrHook =
    (action: string, extra: (body: Payload) => boolean = () => true) =>
    (hook: Delivery) =>
      hook.event === "Merge Request Hook" &&
      hook.body.object_attributes.action === action &&
      extra(hook.body);
  const noteHook =
    (type: string, extra: (body: Payload) => boolean = () => true) =>
    (hook: Delivery) =>
      hook.event === "Note Hook" &&
      hook.body.object_attributes.noteable_type === type &&
      extra(hook.body);

  let iid = 0;
  let branch = "";
  await step(
    "open",
    async () => {
      const opened = await openMergeRequest(asAlice, project, {
        "src/app.ts": lines(10),
      });
      iid = opened.mr.iid;
      branch = opened.branch;
    },
    mrHook("open"),
    "merge-request-open",
  );
  const mrPath = `${p}/merge_requests/${iid}`;

  await step(
    "update: push",
    () =>
      commitFiles(asAlice, project, branch, "change line 2", [
        {
          action: "update",
          file_path: "src/app.ts",
          content: lines(10, " // v2"),
        },
      ]),
    mrHook("update", (b) => Boolean(b.object_attributes.oldrev)),
    "merge-request-update-push",
  );

  await step(
    "update: ready to draft",
    () => ok(asAlice("PUT", mrPath, { title: "Draft: spike change" })),
    mrHook("update", (b) => Boolean(b.changes?.draft)),
    "merge-request-update-ready-to-draft",
  );

  await step(
    "update: draft to ready",
    () => ok(asAlice("PUT", mrPath, { title: "spike change" })),
    mrHook("update", (b) => Boolean(b.changes?.draft)),
    "merge-request-update-draft-to-ready",
  );

  await ok(asRoot("POST", `${p}/labels`, { name: "bug", color: "#d9534f" }));
  await step(
    "update: label added",
    () => ok(asAlice("PUT", mrPath, { add_labels: "bug" })),
    mrHook("update", (b) => Boolean(b.changes?.labels)),
    "merge-request-update-labels",
  );

  await step(
    "update: reviewer added",
    () => ok(asAlice("PUT", mrPath, { reviewer_ids: [bob.id] })),
    mrHook("update", (b) => Boolean(b.changes?.reviewers)),
    "merge-request-update-reviewers",
  );

  await ok(
    asRoot("POST", `${p}/repository/branches`, {
      branch: "release",
      ref: project.defaultBranch,
    }),
  );
  await step(
    "update: target branch changed",
    () => ok(asAlice("PUT", mrPath, { target_branch: "release" })),
    mrHook("update", (b) => Boolean(b.changes?.target_branch)),
    "merge-request-update-target-branch",
  );

  const individual = await step(
    "note: individual note on MR",
    () => ok(asAlice("POST", `${mrPath}/notes`, { body: "Looks fine to me." })),
    noteHook("MergeRequest"),
    "note-merge-request-individual",
  );

  let discussionId = "";
  await step(
    "note: discussion start on MR",
    async () => {
      const discussion = await ok<{ id: string }>(
        asBob("POST", `${mrPath}/discussions`, { body: "Why is line 2 here?" }),
      );
      discussionId = discussion.id;
    },
    noteHook("MergeRequest"),
    "note-merge-request-discussion-start",
  );

  await step(
    "note: discussion reply on MR",
    () =>
      ok(
        asAlice("POST", `${mrPath}/discussions/${discussionId}/notes`, {
          body: "It documents the second value.",
        }),
      ),
    noteHook("MergeRequest"),
    "note-merge-request-discussion-reply",
  );

  const mr = await settled(asAlice, project, iid);
  let diffDiscussionId = "";
  await step(
    "note: diff note on MR",
    async () => {
      const discussion = await ok<{ id: string }>(
        asBob("POST", `${mrPath}/discussions`, {
          body: "Name this better.",
          position: {
            position_type: "text",
            ...mr.diff_refs,
            new_path: "src/app.ts",
            old_path: "src/app.ts",
            new_line: 3,
          },
        }),
      );
      diffDiscussionId = discussion.id;
    },
    noteHook("MergeRequest"),
    "note-merge-request-diff",
  );

  const individualNoteId = individual.match?.body.object_attributes.id;
  await step(
    "note: edit of an MR note",
    () =>
      ok(
        asAlice("PUT", `${mrPath}/notes/${individualNoteId}`, {
          body: "Looks fine to me, edited.",
        }),
      ),
    noteHook("MergeRequest", (b) => b.object_attributes.action === "update"),
    "note-merge-request-edit",
  );

  await step(
    "resolve: first thread",
    () =>
      ok(asAlice("PUT", `${mrPath}/discussions/${discussionId}?resolved=true`)),
    () => false,
    undefined,
    8000,
  );
  await step(
    "resolve: last thread (all threads resolved)",
    () =>
      ok(
        asAlice(
          "PUT",
          `${mrPath}/discussions/${diffDiscussionId}?resolved=true`,
        ),
      ),
    mrHook("update"),
    "merge-request-update-all-threads-resolved",
    20_000,
  );

  hooks.drain();
  const reply = await asBot(
    "POST",
    `${mrPath}/discussions/${individual.match?.body.object_attributes.discussion_id}/notes`,
    { body: "Thanks." },
  );
  await record(file, "Q20: reply to an individual note via discussions API", {
    status: reply.status,
    body: reply.body,
  });
  const discussions = await ok<
    {
      id: string;
      individual_note: boolean;
      notes: { id: number; author: { username: string } }[];
    }[]
  >(asAlice("GET", `${mrPath}/discussions`));
  await record(
    file,
    "Q20: discussions after the reply",
    discussions.map((d) => ({
      id: d.id,
      individual_note: d.individual_note,
      notes: d.notes.map((n) => n.author.username),
    })),
  );
  const botReply = await hooks.collect((all) =>
    all.some(noteHook("MergeRequest")),
  );
  await record(file, "Q20: hooks for the bot reply", summarise(botReply));
  await saveOther(
    botReply,
    noteHook("MergeRequest"),
    "note-merge-request-reply-to-individual-note",
  );

  const before = (await settled(asAlice, project, iid)).sha;
  const race = await step(
    "Q21: note then immediate push",
    async () => {
      await ok(asAlice("POST", `${mrPath}/notes`, { body: "Checking head." }));
      await commitFiles(asAlice, project, branch, "push after note", [
        {
          action: "update",
          file_path: "src/app.ts",
          content: lines(10, " // v3"),
        },
      ]);
    },
    noteHook("MergeRequest"),
  );
  const after = (await settled(asAlice, project, iid)).sha;
  await record(file, "Q21: last_commit.id in the note hook", {
    headWhenNoteWasPosted: before,
    headAfterPush: after,
    noteHookLastCommit: race.match?.body.merge_request?.last_commit?.id,
    mergeRequestKeys: Object.keys(race.match?.body.merge_request ?? {}),
  });

  const issue = await ok<{ iid: number }>(
    asRoot("POST", `${p}/issues`, { title: "spike issue" }),
  );
  await step(
    "note: issue note",
    () =>
      ok(
        asAlice("POST", `${p}/issues/${issue.iid}/notes`, {
          body: "Same here.",
        }),
      ),
    noteHook("Issue"),
    "note-issue",
  );

  await step(
    "note: commit comment",
    () =>
      ok(
        asAlice("POST", `${p}/repository/commits/${after}/comments`, {
          note: "Nice commit.",
        }),
      ),
    noteHook("Commit"),
    "note-commit",
  );

  const closed = await step(
    "close",
    () => ok(asAlice("PUT", mrPath, { state_event: "close" })),
    mrHook("close"),
    "merge-request-close",
  );
  await saveOther(
    closed.collected,
    mrHook("update"),
    "merge-request-update-on-close",
  );
  const reopened = await step(
    "reopen",
    () => ok(asAlice("PUT", mrPath, { state_event: "reopen" })),
    mrHook("reopen"),
    "merge-request-reopen",
  );

  await saveOther(
    reopened.collected,
    mrHook("update"),
    "merge-request-update-on-reopen",
  );
  await settled(asRoot, project, iid);
  await wait(2000);
  await step(
    "merge",
    () => ok(asRoot("PUT", `${mrPath}/merge`)),
    mrHook("merge"),
    "merge-request-merge",
  );

  const systemNotes = await ok<{ id: number; system: boolean; body: string }[]>(
    asAlice("GET", `${mrPath}/notes?per_page=100`),
  );
  await record(
    file,
    "system notes present on the MR (none delivered as Note Hook above?)",
    systemNotes.filter((n) => n.system).map((n) => n.body),
  );
  await hooks.close();
  const final = await ok<MergeRequest>(asAlice("GET", mrPath));
  await record(file, "final state", {
    state: (final as unknown as { state: string }).state,
  });
});
