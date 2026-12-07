import { inject, it } from "vitest";
import { gitlabAdmin } from "../../apps/server/src/test-support/gitlab/fixture.ts";
import {
  accessLevel,
  addMember,
  type Call,
  client,
  commitFiles,
  createHuman,
  type Human,
  hookRecorder,
  type MergeRequest,
  ok,
  openMergeRequest,
  record,
  saveFixture,
  settled,
  summarise,
  uniqueName,
} from "./lib.ts";

const file = "reviewers";

it("sets reviewer states, reviewers and approvals", async () => {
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
  const reporterBot = await admin.createProjectAccessToken(
    project.id,
    accessLevel.reporter,
  );
  const asAlice = client(alice.token);
  const asBot = client(bot.token);
  const asReporterBot = client(reporterBot.token);
  const asRoot = client(inject("gitlabRootToken"));
  const p = `projects/${project.id}`;
  const names = new Map<string, string>([
    [bot.username, "bot"],
    [reporterBot.username, "reporter-bot"],
    [alice.username, "alice"],
    [bob.username, "bob"],
  ]);
  const who = (username: string) => names.get(username) ?? username;

  async function open(reviewers: Human[] = []) {
    const { branch, mr } = await openMergeRequest(
      asAlice,
      project,
      { [`src/${uniqueName("f")}.ts`]: "export const a = 1;\n" },
      { reviewer_ids: reviewers.map((r) => r.id) },
    );
    return { branch, iid: mr.iid, path: `${p}/merge_requests/${mr.iid}` };
  }

  async function state(path: string) {
    const reviewers = await ok<{ user: { username: string }; state: string }[]>(
      asRoot("GET", `${path}/reviewers`),
    );
    const mr = await ok<MergeRequest>(asRoot("GET", path));
    const approvals = await ok<{
      approved_by: { user: { username: string } }[];
    }>(asRoot("GET", `${path}/approvals`));
    return {
      reviewers: reviewers.map((r) => `${who(r.user.username)}:${r.state}`),
      detailed_merge_status: mr.detailed_merge_status,
      approvedBy: approvals.approved_by.map((a) => who(a.user.username)),
    };
  }

  async function publish(as: Call, path: string, reviewerState: string) {
    const reply = await as("POST", `${path}/draft_notes/bulk_publish`, {
      reviewer_state: reviewerState,
    });
    return { status: reply.status, body: reply.body, after: await state(path) };
  }

  // Q3, Q11: no human reviewer
  const solo = await open();
  const hooks = await hookRecorder(admin, project);
  await record(
    file,
    "Q3: bot bulk_publish requested_changes, no drafts, no reviewers",
    await publish(asBot, solo.path, "requested_changes"),
  );
  const stateHooks = await hooks.collect(
    (all) => all.some((h) => h.event === "Merge Request Hook"),
    3000,
    20_000,
  );
  await record(
    file,
    "Q2: hooks fired by bulk_publish with reviewer_state",
    summarise(stateHooks),
  );
  const stateHook = stateHooks.find((h) => h.event === "Merge Request Hook");
  if (stateHook) {
    await saveFixture("merge-request-update-reviewer-state", stateHook, [
      [inject("gitlabUrl"), "https://gitlab.example.com"],
      ["git@127.0.0.1:", "git@gitlab.example.com:"],
      [bot.username, "project_1_bot_crunch_it"],
      [reporterBot.username, "project_1_bot_reporter"],
      [group.full_path, "acme"],
      [project.path.split("/")[1] as string, "app"],
      [alice.username, "alice"],
      [bob.username, "bob"],
      [/change-[0-9a-f]{8}/g, "feature"],
      [/bot-[0-9a-f]{8}/g, "crunch-it-bot"],
    ]);
  }
  await hooks.close();
  await record(
    file,
    "Q3/Q11: then bulk_publish reviewed, no drafts",
    await publish(asBot, solo.path, "reviewed"),
  );
  await record(
    file,
    "Q3: then requested_changes again",
    await publish(asBot, solo.path, "requested_changes"),
  );
  const approve = await asBot("POST", `${solo.path}/approve`);
  await record(file, "Q11: then POST approve", {
    status: approve.status,
    after: await state(solo.path),
  });
  const unapprove = await asBot("POST", `${solo.path}/unapprove`);
  await record(file, "Q11: then POST unapprove", {
    status: unapprove.status,
    after: await state(solo.path),
  });
  await record(
    file,
    "Q3: invalid reviewer_state value approved",
    await publish(asBot, solo.path, "approved"),
  );

  // Q4: reporter bot
  const reporterMr = await open();
  await record(
    file,
    "Q4: reporter bot bulk_publish requested_changes",
    await publish(asReporterBot, reporterMr.path, "requested_changes"),
  );
  const reporterApprove = await asReporterBot(
    "POST",
    `${reporterMr.path}/approve`,
  );
  await record(file, "Q4: reporter bot approve", {
    status: reporterApprove.status,
    body: reporterApprove.body,
  });

  // Q6: a human reviewer is already set
  const withBob = await open([bob]);
  await record(
    file,
    "Q6: MR opened with bob as reviewer",
    await state(withBob.path),
  );
  await record(
    file,
    "Q6: bot bulk_publish requested_changes with bob as reviewer",
    await publish(asBot, withBob.path, "requested_changes"),
  );
  await record(
    file,
    "Q6: bot bulk_publish reviewed with bob as reviewer",
    await publish(asBot, withBob.path, "reviewed"),
  );

  const both = await asAlice("PUT", withBob.path, {
    reviewer_ids: [bob.id, bot.userId],
  });
  await record(file, "Q6: PUT reviewer_ids [bob, bot]", {
    status: both.status,
    after: await state(withBob.path),
  });
  const botFirst = await asAlice("PUT", withBob.path, {
    reviewer_ids: [bot.userId, bob.id],
  });
  await record(file, "Q6: PUT reviewer_ids [bot, bob]", {
    status: botFirst.status,
    after: await state(withBob.path),
  });
  await ok(asAlice("PUT", withBob.path, { reviewer_ids: [bob.id] }));

  const quick = await asBot("POST", `${withBob.path}/notes`, {
    body: `/assign_reviewer @${bot.username}`,
  });
  await record(
    file,
    "Q6: bot posts /assign_reviewer @bot with bob as reviewer",
    {
      status: quick.status,
      body: quick.body,
      after: await state(withBob.path),
    },
  );

  // Q9
  const approvalMr = await open();
  const head = (await settled(asBot, project, approvalMr.iid)).sha;
  const approveHead = await asBot("POST", `${approvalMr.path}/approve`, {
    sha: head,
  });
  await record(file, "Q9: approve with current sha", {
    status: approveHead.status,
    after: await state(approvalMr.path),
  });
  await commitFiles(asAlice, project, approvalMr.branch, "second commit", [
    {
      action: "create",
      file_path: `src/${uniqueName("g")}.ts`,
      content: "export const b = 2;\n",
    },
  ]);
  await settled(asBot, project, approvalMr.iid);
  await record(file, "Q9: after a normal push", await state(approvalMr.path));
  await ok(asBot("POST", `${approvalMr.path}/unapprove`));
  const forced = await commitFiles(
    asAlice,
    project,
    approvalMr.branch,
    "force pushed",
    [
      {
        action: "create",
        file_path: `src/${uniqueName("h")}.ts`,
        content: "export const c = 3;\n",
      },
    ],
    project.defaultBranch,
  ).catch((error: Error) => error.message);
  const forcedWithFlag = await asAlice("POST", `${p}/repository/commits`, {
    branch: approvalMr.branch,
    start_branch: project.defaultBranch,
    force: true,
    commit_message: "force pushed",
    actions: [
      {
        action: "create",
        file_path: `src/${uniqueName("h")}.ts`,
        content: "export const c = 3;\n",
      },
    ],
  });
  await settled(asBot, project, approvalMr.iid);
  const staleApprove = await asBot("POST", `${approvalMr.path}/approve`, {
    sha: head,
  });
  await record(file, "Q9: approve with the pre-force-push sha", {
    commitWithoutForce: typeof forced === "string" ? forced : "accepted",
    forcePushStatus: forcedWithFlag.status,
    status: staleApprove.status,
    body: staleApprove.body,
    after: await state(approvalMr.path),
  });
});
