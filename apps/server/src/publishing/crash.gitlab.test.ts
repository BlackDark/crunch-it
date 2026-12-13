import { setTimeout as sleep } from "node:timers/promises";
import {
  defaultLearningCaps,
  type Finding,
  findingMarker,
  learningMarker,
  noteMarker,
  renderNote,
  replyMarker,
  statusMarker,
} from "@crunch-it/core";
import { describe, expect, it, onTestFinished } from "vitest";
import type { GitlabDiscussion } from "../forge/gitlab.ts";
import { addLearning } from "../learnings/learning-store.ts";
import {
  asBot,
  botDiscussions,
  changedFile,
  diffs,
  finding,
  gitlab,
  lines,
  push,
  type Setup,
  scheduleRun,
  settledRun,
  setUp,
  startRunWorker,
  statusNotes,
  submit,
} from "../test-support/gitlab/merge-request.ts";
import { accessLevel, human } from "../test-support/gitlab/notes.ts";
import { gate } from "../test-support/resilience.ts";
import type { RunPlan } from "./publish-run.ts";
import { learningTarget } from "./run-learnings.ts";

type Request = { method: string; url: string };

/**
 * A fetch that freezes the pod once `trigger` matches a request: the request
 * reaches GitLab, but the response is held until `thaw`. Register the thaw
 * after the worker: finished hooks run in reverse, and a frozen worker
 * cannot stop.
 */
function freezer(
  trigger: (request: Request) => boolean,
  inner: typeof fetch = fetch,
) {
  const frozen = gate();
  const thawed = gate();
  let fired = false;
  const fetcher: typeof fetch = async (input, init) => {
    const response = await inner(input, init);
    const request = { method: init?.method ?? "GET", url: String(input) };
    if (!fired && trigger(request)) {
      fired = true;
      frozen.open();
      await thawed.opened;
    }
    return response;
  };
  return { fetch: fetcher, frozen: frozen.opened, thaw: thawed.open };
}

function nth(count: number, match: (request: Request) => boolean) {
  let seen = 0;
  return (request: Request) => match(request) && ++seen === count;
}

const draftCreate = ({ method, url }: Request) =>
  method === "POST" && url.endsWith("/draft_notes");
const bulkPublish = ({ method, url }: Request) =>
  method === "POST" && url.endsWith("/draft_notes/bulk_publish");
const discussionsRead = ({ method, url }: Request) =>
  method === "GET" && /\/discussions\?/.test(url);
const discussionReply = ({ method, url }: Request) =>
  method === "POST" && /\/discussions\/[^/]+\/notes$/.test(url);

async function killPod(setup: Setup) {
  await setup.sql`
    update change_request set lease_owner = 'killed-pod',
      lease_expires_at = now() - interval '1 second'
    where id = ${setup.changeRequestId}`;
}

const reviewScenario = (findings: Finding[]) => ({
  replies: [
    { toolCalls: findings.map(submit) },
    { text: "done" },
    { text: "guide done" },
    { text: "Walkthrough." },
  ],
});

const threeFindings = [
  finding({ startLine: 9, endLine: 9, message: "First." }),
  finding({ startLine: 10, endLine: 10, message: "Second." }),
  finding({ side: "old", startLine: 5, endLine: 5, message: "Deleted." }),
];

async function findingRows(setup: Setup) {
  return setup.sql<
    { id: string; state: string; discussionId: string | null }[]
  >`
    select id::text, state, discussion_id as "discussionId"
    from finding where change_request_id = ${setup.changeRequestId} order by id`;
}

async function draftNotes(setup: Setup) {
  return gitlab().api<unknown[]>(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/draft_notes`,
  );
}

async function expectEachFindingOnce(setup: Setup, count: number) {
  const discussions = await botDiscussions(setup);
  const markers = discussions.map((d) => noteMarker(d.notes[0]?.body ?? ""));
  expect(new Set(markers).size).toBe(markers.length);
  expect(discussions).toHaveLength(count);
  const rows = await findingRows(setup);
  expect(rows).toHaveLength(count);
  for (const row of rows) {
    expect(row.state).toBe("open");
    const discussion = discussions.find((d) => d.id === row.discussionId);
    expect(noteMarker(discussion?.notes[0]?.body ?? "")).toBe(
      findingMarker(row.id),
    );
  }
  expect(await draftNotes(setup)).toEqual([]);
}

/** Runs a review on pod w1 until `trigger` freezes it, then lets w2 resume. */
async function crashDuringReview(
  setup: Setup,
  findings: Finding[],
  trigger: (request: Request) => boolean,
  options: { fetch?: typeof fetch; beforeResume?: () => Promise<void> } = {},
) {
  const pod = freezer(trigger, options.fetch);
  await startRunWorker(setup, reviewScenario(findings), {
    owner: "w1",
    fetch: pod.fetch,
  });
  onTestFinished(pod.thaw);
  await scheduleRun(setup);
  await pod.frozen;
  await killPod(setup);
  await options.beforeResume?.();
  await startRunWorker(setup, { replies: [] }, { owner: "w2" });
  return { ended: await settledRun(setup), thaw: pod.thaw };
}

describe("a pod killed while publishing a Review", () => {
  it("after some draft notes: the resumed Run posts every Finding once", async () => {
    const setup = await setUp();
    const { ended } = await crashDuringReview(
      setup,
      threeFindings,
      nth(2, draftCreate),
    );

    expect(ended).toEqual({ state: "completed", error: null });
    await expectEachFindingOnce(setup, 3);
  });

  it("after bulk_publish with a push before the resume: completes, records every thread and posts the dropped draft", async () => {
    const setup = await setUp();
    const ghost = finding({
      startLine: 9,
      endLine: 9,
      title: "Finding",
      category: "style",
      message: "Ghost.",
    });
    const badPosition: typeof fetch = async (input, init) => {
      if (draftCreate({ method: init?.method ?? "GET", url: String(input) })) {
        const body = JSON.parse(String(init?.body));
        if (String(body.note).includes("Ghost.")) body.position.new_line = 999;
        return fetch(input, { ...init, body: JSON.stringify(body) });
      }
      return fetch(input, init);
    };
    const { ended } = await crashDuringReview(
      setup,
      [...threeFindings, ghost],
      bulkPublish,
      {
        fetch: badPosition,
        beforeResume: () => push(setup, lines([...changedFile, "pushed"])),
      },
    );

    expect(ended).toEqual({ state: "completed", error: null });
    await expectEachFindingOnce(setup, 4);
    const posted = (await botDiscussions(setup)).find((d) =>
      d.notes[0]?.body.includes("Ghost."),
    );
    expect(posted?.notes[0]?.position).toBeUndefined();
    const [run] = await setup.sql`
      select bulk_published_at is not null as "bulkPublished" from run`;
    expect(run).toEqual({ bulkPublished: true });
  });

  it("before the database write: the resumed Run posts nothing new and records every thread", async () => {
    const setup = await setUp();
    const { ended } = await crashDuringReview(
      setup,
      threeFindings,
      nth(4, discussionsRead),
    );

    expect(ended).toEqual({ state: "completed", error: null });
    await expectEachFindingOnce(setup, 3);
  });

  it("a paused pod that wakes after another pod resumed posts no duplicate", async () => {
    const setup = await setUp();
    const { ended, thaw } = await crashDuringReview(
      setup,
      threeFindings.slice(0, 2),
      nth(2, draftCreate),
    );
    expect(ended).toEqual({ state: "completed", error: null });

    thaw();
    await sleep(3000);
    await expectEachFindingOnce(setup, 2);
  });
});

async function publishingRun(
  setup: Setup,
  options: { kind?: string; publishAttempts?: number } = {},
) {
  const [row] = await setup.sql<{ id: number }[]>`
    insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at,
      publish_attempts, started_at)
    values (${setup.changeRequestId}, 'group/app', ${options.kind ?? "review"}, 'publishing',
      now(), now(), ${options.publishAttempts ?? 1}, now())
    returning id::int`;
  return row?.id ?? 0;
}

async function storePlan(setup: Setup, runId: number, plan: RunPlan) {
  await setup.sql`update run set plan = ${setup.sql.json(plan as never)} where id = ${runId}`;
  await killPod(setup);
}

async function pendingFinding(
  setup: Setup,
  runId: number,
  f: Finding,
  fields: { state?: string; replaces?: string; discussionId?: string } = {},
) {
  const [row] = await setup.sql<{ id: string }[]>`
    insert into finding (change_request_id, first_run_id, severity, category,
      message, path, start_line, end_line, side, state, replaces_finding_id,
      discussion_id)
    values (${setup.changeRequestId}, ${runId}, ${f.severity}, ${f.category},
      ${f.message}, ${f.path}, ${f.startLine}, ${f.endLine}, ${f.side},
      ${fields.state ?? "pending"}, ${fields.replaces ?? null},
      ${fields.discussionId ?? null})
    returning id::text`;
  return row?.id ?? "";
}

async function postAsBot(setup: Setup, body: string) {
  const created = await asBot(setup).createDiscussion(
    setup.project.id,
    setup.iid,
    body,
  );
  if (!created.ok) throw new Error(created.error);
  return created.value;
}

async function reviewPlan(
  setup: Setup,
  findings: { id: string; finding: Finding }[],
): Promise<RunPlan> {
  const { headSha, diffs: mergeRequestDiffs } = await diffs(setup);
  return {
    kind: "review",
    headSha,
    targetBranch: setup.project.defaultBranch,
    diffs: mergeRequestDiffs,
    reviewerState: "reviewed",
    walkthrough: "Walkthrough.",
    findings,
    resolve: [],
  };
}

describe("reconciling a Run that ends without completing", () => {
  it("replaces a dismissed Finding exactly once and retires the old row", async () => {
    const setup = await setUp();
    const earlier = await publishingRun(setup);
    await setup.sql`update run set state = 'completed' where id = ${earlier}`;
    const old = finding({ startLine: 9, endLine: 9, message: "Old." });
    const dismissed = await pendingFinding(setup, earlier, old, {
      state: "dismissed",
      discussionId: (await postAsBot(setup, "Old.")).id,
    });
    const runId = await publishingRun(setup);
    const replacement = finding({ startLine: 9, endLine: 9, message: "New." });
    const id = await pendingFinding(setup, runId, replacement, {
      replaces: dismissed,
    });
    await storePlan(
      setup,
      runId,
      await reviewPlan(setup, [{ id, finding: replacement }]),
    );
    const pod = freezer(bulkPublish);
    await startRunWorker(setup, { replies: [] }, { fetch: pod.fetch });
    onTestFinished(pod.thaw);
    await pod.frozen;
    await killPod(setup);
    await startRunWorker(setup, { replies: [] }, { owner: "w2" });

    expect(await settledRun(setup)).toEqual({
      state: "completed",
      error: null,
    });
    const replaced = (await botDiscussions(setup)).filter(
      (d) => noteMarker(d.notes[0]?.body ?? "") === findingMarker(id),
    );
    expect(replaced).toHaveLength(1);
    expect(
      await setup.sql`select id::text, state from finding order by id`,
    ).toEqual([
      { id: dismissed, state: "retired" },
      { id, state: "open" },
    ]);
  });

  it("a Run that runs out of publish attempts opens posted Findings, deletes the rest and edits the Status Comment", async () => {
    const setup = await setUp();
    const status = await asBot(setup).createNote(
      setup.project.id,
      setup.iid,
      renderNote({
        segments: ["**crunch-it** · Publishing"],
        marker: statusMarker,
      }),
    );
    if (!status.ok) throw new Error(status.error);
    const runId = await publishingRun(setup, { publishAttempts: 5 });
    const posted = await pendingFinding(setup, runId, finding({}));
    await pendingFinding(setup, runId, finding({}));
    const discussion = await postAsBot(
      setup,
      renderNote({ segments: ["Posted."], marker: findingMarker(posted) }),
    );
    await storePlan(setup, runId, await reviewPlan(setup, []));
    await startRunWorker(setup, { replies: [] });

    expect(await settledRun(setup)).toMatchObject({ state: "failed" });
    await expect
      .poll(() => findingRows(setup))
      .toEqual([{ id: posted, state: "open", discussionId: discussion.id }]);
    await expect
      .poll(async () => (await statusNotes(setup)).map((n) => n.body))
      .toEqual([expect.stringContaining("The review failed.")]);
  });

  it("keeps the rows pending while GitLab is unreachable, and the next Run reconciles them first", async () => {
    const setup = await setUp();
    const runId = await publishingRun(setup, { publishAttempts: 5 });
    const posted = await pendingFinding(setup, runId, finding({}));
    await pendingFinding(setup, runId, finding({}));
    await postAsBot(
      setup,
      renderNote({ segments: ["Posted."], marker: findingMarker(posted) }),
    );
    await storePlan(setup, runId, await reviewPlan(setup, []));
    const unreachable = await startRunWorker(
      setup,
      { replies: [] },
      { fetch: async () => new Response("down", { status: 503 }) },
    );

    expect(await settledRun(setup)).toMatchObject({ state: "failed" });
    await sleep(1000);
    expect((await findingRows(setup)).map((r) => r.state)).toEqual([
      "pending",
      "pending",
    ]);
    await unreachable.stop();

    await startRunWorker(setup, { replies: [] }, { owner: "w2" });
    await scheduleRun(setup, "cleanup");
    expect(await settledRun(setup)).toEqual({
      state: "completed",
      error: null,
    });
    expect(await findingRows(setup)).toEqual([
      expect.objectContaining({ id: posted, state: "open" }),
    ]);
  });

  it("edits an existing Status Comment when a Run is reaped into retry_wait", async () => {
    const setup = await setUp();
    const status = await asBot(setup).createNote(
      setup.project.id,
      setup.iid,
      renderNote({
        segments: ["**crunch-it** · Reviewing"],
        marker: statusMarker,
      }),
    );
    if (!status.ok) throw new Error(status.error);
    await setup.sql`
      insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at, started_at)
      values (${setup.changeRequestId}, 'group/app', 'review', 'running', now(), now(), now())`;
    await killPod(setup);
    await startRunWorker(setup, { replies: [] });

    await expect
      .poll(async () => (await statusNotes(setup))[0]?.body, {
        timeout: 10_000,
      })
      .toContain("Retrying the review of");
    expect(await statusNotes(setup)).toHaveLength(1);
  });
});

describe("a reply Run", () => {
  it("killed after two of three replies posts only the third when resumed", async () => {
    const setup = await setUp();
    const base = `projects/${setup.project.id}/merge_requests/${setup.iid}`;
    const threads = [
      await gitlab().api<GitlabDiscussion>("POST", `${base}/discussions`, {
        body: "Question one?",
      }),
      await gitlab().api<GitlabDiscussion>("POST", `${base}/discussions`, {
        body: "Question two?",
      }),
    ];
    const standalone = await gitlab().api<{ id: number }>(
      "POST",
      `${base}/notes`,
      { body: "A standalone comment?" },
    );
    const all = await gitlab().api<GitlabDiscussion[]>(
      "GET",
      `${base}/discussions`,
    );
    const individual = all.find((d) =>
      d.notes.some((n) => n.id === standalone.id),
    );
    const discussionIds = [...threads.map((d) => d.id), individual?.id ?? ""];
    const runId = await publishingRun(setup, { kind: "reply" });
    await storePlan(setup, runId, {
      kind: "reply",
      replies: discussionIds.map((discussionId, i) => ({
        discussionId,
        text: `Answer ${i + 1}.`,
      })),
    });
    const pod = freezer(nth(2, discussionReply));
    await startRunWorker(setup, { replies: [] }, { fetch: pod.fetch });
    onTestFinished(pod.thaw);
    await pod.frozen;
    await killPod(setup);
    await startRunWorker(setup, { replies: [] }, { owner: "w2" });

    expect(await settledRun(setup)).toEqual({
      state: "completed",
      error: null,
    });
    const after = await gitlab().api<GitlabDiscussion[]>(
      "GET",
      `${base}/discussions`,
    );
    for (const discussionId of discussionIds) {
      const replies = after
        .find((d) => d.id === discussionId)
        ?.notes.filter((n) => n.author.id === setup.bot.userId);
      expect(replies?.map((n) => noteMarker(n.body))).toEqual([
        replyMarker(runId, discussionId),
      ]);
    }
  });
});

describe("a cleanup Run after the merge request is closed", () => {
  async function closedWithDraft(setup: Setup) {
    const draft = await asBot(setup).createDraftNote(
      setup.project.id,
      setup.iid,
      "Leftover.",
    );
    if (!draft.ok) throw new Error(draft.error);
    await gitlab().api(
      "PUT",
      `projects/${setup.project.id}/merge_requests/${setup.iid}`,
      { state_event: "close" },
    );
    await startRunWorker(setup, { replies: [] });
    await scheduleRun(setup, "cleanup");
    expect(await settledRun(setup)).toEqual({
      state: "completed",
      error: null,
    });
    expect(await draftNotes(setup)).toEqual([]);
  }

  it("deletes leftover draft notes and edits the existing Status Comment", async () => {
    const setup = await setUp();
    const status = await asBot(setup).createNote(
      setup.project.id,
      setup.iid,
      renderNote({
        segments: ["**crunch-it** · Reviewing"],
        marker: statusMarker,
      }),
    );
    if (!status.ok) throw new Error(status.error);
    await closedWithDraft(setup);

    const notes = await statusNotes(setup);
    expect(notes.map((n) => n.id)).toEqual([status.value.id]);
    expect(notes[0]?.body).toContain("Merge request closed");
  });

  it("creates no Status Comment when none exists", async () => {
    const setup = await setUp();
    await closedWithDraft(setup);

    const notes = await gitlab().api<{ author: { id: number } }[]>(
      "GET",
      `projects/${setup.project.id}/merge_requests/${setup.iid}/notes`,
    );
    expect(notes.filter((n) => n.author.id === setup.bot.userId)).toEqual([]);
  });
});

describe("a Review with Learnings", () => {
  it("follows an active Learning, stores it as applied and proposes one from a dismissed Finding once despite a crash", async () => {
    const setup = await setUp();
    const developer = await human(setup, accessLevel.developer);
    const host = { learningsAllowed: true };
    const first = await startRunWorker(
      setup,
      reviewScenario([
        finding({ startLine: 9, endLine: 9, message: "Raw SQL." }),
      ]),
      { host },
    );
    await scheduleRun(setup);
    expect(await settledRun(setup)).toEqual({
      state: "completed",
      error: null,
    });
    await first.stop();
    const [dismissed] = await findingRows(setup);
    await developer.api(
      "PUT",
      `projects/${setup.project.id}/merge_requests/${setup.iid}/discussions/${dismissed?.discussionId}?resolved=true`,
    );
    const [project] = await setup.sql<{ id: string; path: string }[]>`
      select id, path from project`;
    const target = await learningTarget(setup.sql, {
      projectRowId: Number(project?.id),
      projectPath: project?.path ?? "",
    });
    const added = await addLearning(
      setup.sql,
      target,
      { text: "Prefer `const`.", active: true, source: "cli", author: "ops" },
      defaultLearningCaps,
    );
    if (!added.ok) throw new Error("no Learning");
    await push(setup, lines(changedFile.with(2, "a later push")));

    const pod = freezer(nth(1, discussionReply));
    const second = await startRunWorker(
      setup,
      {
        replies: [
          {
            toolCalls: [
              {
                name: "report_applied_learnings",
                args: { ids: [added.value.id] },
              },
            ],
          },
          { text: "done" },
          {
            toolCalls: [
              {
                name: "propose_learning",
                args: {
                  findingId: dismissed?.id,
                  text: "Raw SQL is fine in this module.",
                },
              },
            ],
          },
          { text: "follow-up done" },
          { text: "Walkthrough." },
        ],
      },
      { owner: "w1", fetch: pod.fetch, host },
    );
    onTestFinished(pod.thaw);
    await scheduleRun(setup);
    await pod.frozen;
    await killPod(setup);
    await startRunWorker(setup, { replies: [] }, { owner: "w2", host });

    expect(await settledRun(setup)).toEqual({
      state: "completed",
      error: null,
    });
    expect(JSON.stringify(second.model.requests[0]?.body)).toContain(
      `#${added.value.id}: Prefer \`const\`.`,
    );
    const [proposal] = await setup.sql<{ id: string; state: string }[]>`
      select id::text, state from learning where source_finding_id = ${Number(dismissed?.id)}`;
    expect(proposal?.state).toBe("pending");
    const thread = (await botDiscussions(setup)).find(
      (d) => d.id === dismissed?.discussionId,
    );
    const replies = (thread?.notes ?? []).filter(
      (n) => noteMarker(n.body) === learningMarker(Number(proposal?.id)),
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]?.body).toContain(`Proposed Learning #${proposal?.id}:`);
    const [applied] = await setup.sql<{ applied: boolean }[]>`
      select last_applied_at is not null as applied from learning
      where id = ${added.value.id}`;
    expect(applied?.applied).toBe(true);
    const [status] = await statusNotes(setup);
    expect(status?.body).toContain(
      `This Review applied Learnings #${added.value.id}.`,
    );
  });
});
