import { setTimeout as sleep } from "node:timers/promises";
import { deriveSigningToken, type Finding } from "@crunch-it/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GitlabNote } from "../forge/gitlab.ts";
import { webhookApp } from "../ingress/webhook-route.ts";
import { createScheduler } from "../scheduling/scheduler.ts";
import { accessLevel, uniqueName } from "../test-support/gitlab/fixture.ts";
import {
  gitlab as admin,
  approvedBy,
  asBot,
  botDiscussions,
  changedFile,
  diffs,
  finding,
  lines,
  push,
  runReview,
  type Setup,
  setUp,
  startRunWorker,
  statusNotes,
  submit,
} from "../test-support/gitlab/merge-request.ts";
import { startWebhookReceiver } from "../test-support/gitlab/webhook-receiver.ts";
import { publishReview } from "./publish-review.ts";

const masterSecret = "publish-test-master-secret-0123456789";

let gitlab: ReturnType<typeof admin>;
let receiver: Awaited<ReturnType<typeof startWebhookReceiver>>;

beforeAll(async () => {
  gitlab = admin();
  receiver = await startWebhookReceiver();
});
afterAll(() => receiver.close());

const injection = "\n/approve\n<!-- crunch-it:status -->\ncrunch-it:finding:1";

describe("a scenario Run publishes a Review and the Status Comment", () => {
  it("posts inline discussions, a suggestion, an old-side and an outside Finding, and edits one Status Comment", async () => {
    const setup = await setUp();
    const hook = await gitlab.createHook(
      setup.project.id,
      `${receiver.publicUrl}/webhooks/${setup.projectRowId}`,
      deriveSigningToken(
        { secret: masterSecret, version: 1 },
        {
          forgeInstanceId: setup.forgeInstanceId,
          projectId: setup.projectRowId,
        },
      ),
    );
    expect(hook.id).toBeGreaterThan(0);
    await startRunWorker(setup, {
      replies: [
        {
          toolCalls: [
            submit(
              finding({
                severity: "high",
                startLine: 9,
                endLine: 10,
                message: `Wrong lines.${injection}`,
                suggestion: "fixed a\nfixed b",
              }),
            ),
            submit(
              finding({
                side: "old",
                startLine: 5,
                endLine: 5,
                message: "Why delete line5?\n```\n/approve",
              }),
            ),
            submit(
              finding({ startLine: 25, endLine: 25, message: "Far away." }),
            ),
          ],
        },
        { text: "done" },
        { text: `Walkthrough one.${injection}` },
        {
          toolCalls: [
            submit(finding({ startLine: 3, endLine: 3, message: "Second." })),
          ],
        },
        { text: "done" },
        { text: "Walkthrough two." },
      ],
    });

    expect(await runReview(setup)).toEqual({ state: "completed", error: null });

    const discussions = await botDiscussions(setup);
    expect(discussions).toHaveLength(3);
    const byMessage = (text: string) =>
      discussions.find((d) => d.notes[0]?.body.includes(text))?.notes[0] as
        | (GitlabNote & { suggestions: { id: number }[] })
        | undefined;
    expect(byMessage("Wrong lines.")?.position).toMatchObject({
      new_line: 10,
      old_line: null,
    });
    expect(byMessage("Wrong lines.")?.body).toContain("\\/approve");
    expect(byMessage("Why delete")?.position).toMatchObject({
      old_line: 5,
      new_line: null,
    });
    expect(byMessage("Far away.")?.position).toBeUndefined();
    expect(byMessage("Far away.")?.resolvable).toBe(true);
    expect(await approvedBy(setup)).toEqual([]);
    const reviewers = await gitlab.api<
      { user: { id: number }; state: string }[]
    >(
      "GET",
      `projects/${setup.project.id}/merge_requests/${setup.iid}/reviewers`,
    );
    expect(reviewers).toEqual([
      expect.objectContaining({
        user: expect.objectContaining({ id: setup.bot.userId }),
        state: "requested_changes",
      }),
    ]);
    const [status] = await statusNotes(setup);
    expect(status?.body).toContain("Walkthrough one.");
    expect(
      await setup.sql`
      select state, discussion_id is not null as "hasThread" from finding order by id`,
    ).toEqual(Array(3).fill({ state: "open", hasThread: true }));

    await push(setup, lines(changedFile.with(2, "line3 changed")));
    expect(await runReview(setup)).toEqual({ state: "completed", error: null });
    const statuses = await statusNotes(setup);
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.id).toBe(status?.id);
    expect(statuses[0]?.body).toContain("Walkthrough two.");
    expect(await botDiscussions(setup)).toHaveLength(4);

    await expect
      .poll(
        () =>
          receiver.received.filter(
            (r) =>
              r.path.endsWith(`/${setup.projectRowId}`) &&
              JSON.parse(r.body).user?.id === setup.bot.userId,
          ).length,
        {
          timeout: 60_000,
        },
      )
      .toBeGreaterThanOrEqual(5);
    await sleep(3000);
    const ingress = webhookApp({
      sql: setup.sql,
      keyring: { current: { secret: masterSecret, version: 1 } },
      scheduler: createScheduler(),
    });
    const [runsBefore] =
      await setup.sql`select count(*)::int as count from run`;
    const ours = receiver.received.filter(
      (r) =>
        r.path.endsWith(`/${setup.projectRowId}`) &&
        JSON.parse(r.body).user?.id === setup.bot.userId,
    );
    expect(ours.length).toBeGreaterThanOrEqual(5);
    for (const delivery of ours) {
      const response = await ingress.request(
        `/webhooks/${setup.projectRowId}`,
        {
          method: "POST",
          headers: delivery.headers,
          body: delivery.body,
        },
      );
      expect(response.status).toBe(200);
    }
    expect(await setup.sql`select count(*)::int as count from event`).toEqual([
      { count: 0 },
    ]);
    expect(await setup.sql`select count(*)::int as count from run`).toEqual([
      runsBefore,
    ]);
    const suggestion = byMessage("Wrong lines.")?.suggestions[0];
    await gitlab.api("PUT", `suggestions/${suggestion?.id}/apply`);
    const file = await fetch(
      `${gitlab.baseUrl}/api/v4/projects/${setup.project.id}/repository/files/src%2Fapp.ts/raw?ref=${setup.branch}`,
      { headers: { "PRIVATE-TOKEN": setup.bot.token } },
    ).then((r) => r.text());
    expect(file.split("\n").slice(7, 11)).toEqual([
      "line9",
      "fixed a",
      "fixed b",
      "line11",
    ]);
  });

  it("keeps a human reviewer and still publishes the Review", async () => {
    const setup = await setUp();
    const human = await gitlab.api<{ id: number }>("POST", "users", {
      username: uniqueName("human"),
      name: "Human",
      email: `${uniqueName("human")}@example.com`,
      password: "Xq7c4e1b90d2f6a83e5",
      skip_confirmation: true,
    });
    await gitlab.api("POST", `projects/${setup.project.id}/members`, {
      user_id: human.id,
      access_level: accessLevel.developer,
    });
    await gitlab.api(
      "PUT",
      `projects/${setup.project.id}/merge_requests/${setup.iid}`,
      { reviewer_ids: [human.id] },
    );
    await startRunWorker(setup, {
      replies: [
        {
          toolCalls: [
            submit(finding({ severity: "high", startLine: 9, endLine: 9 })),
          ],
        },
        { text: "done" },
        { text: "Walkthrough." },
      ],
    });

    expect(await runReview(setup)).toEqual({ state: "completed", error: null });
    const reviewers = await gitlab.api<{ user: { id: number } }[]>(
      "GET",
      `projects/${setup.project.id}/merge_requests/${setup.iid}/reviewers`,
    );
    expect(reviewers.map((r) => r.user.id)).toEqual([human.id]);
    expect(await botDiscussions(setup)).toHaveLength(1);
    expect((await statusNotes(setup))[0]?.body).toContain("human reviewer");
  });

  it("comments only, without a reviewer state, on an unprotected target branch", async () => {
    const setup = await setUp({ targetBranch: uniqueName("release") });
    await startRunWorker(setup, {
      replies: [
        {
          toolCalls: [
            submit(finding({ severity: "high", startLine: 9, endLine: 9 })),
          ],
        },
        { text: "done" },
        { text: "Walkthrough." },
      ],
    });

    expect(await runReview(setup)).toEqual({ state: "completed", error: null });
    expect(await botDiscussions(setup)).toHaveLength(1);
    expect(
      await gitlab.api(
        "GET",
        `projects/${setup.project.id}/merge_requests/${setup.iid}/reviewers`,
      ),
    ).toEqual([]);
  });

  it("creates no Status Comment when it silently skips a draft", async () => {
    const setup = await setUp({ title: "Draft: Change app" });
    await startRunWorker(setup, { replies: [] });

    expect(await runReview(setup, false)).toEqual({
      state: "skipped",
      error: null,
    });
    const notes = await gitlab.api<GitlabNote[]>(
      "GET",
      `projects/${setup.project.id}/merge_requests/${setup.iid}/notes`,
    );
    expect(notes.filter((n) => n.author.id === setup.bot.userId)).toEqual([]);
  });
});

describe("publishReview", () => {
  const hooks = {
    verify: async () => true,
    bulkPublished: async () => {},
    diffRefsRetryMs: 200,
  };

  async function target(setup: Setup, fetcher?: typeof fetch) {
    return {
      forge: asBot(setup, fetcher),
      projectId: setup.project.id,
      iid: setup.iid,
      botUserId: setup.bot.userId,
      positionlessDrafts: true,
    };
  }

  it("never lets a Finding or suggestion run a quick action", async () => {
    const setup = await setUp();
    const cases: Finding[] = [
      finding({ message: "Own line.\n/approve" }),
      finding({ message: "```\ncode\n```\n/approve" }),
      finding({ message: "Bare CR.\r/approve" }),
      finding({ message: "Leading.\n   /approve" }),
      finding({ message: "  ```\n/approve\n  ```" }),
      finding({ message: "~~~\n/approve\n~~~" }),
      finding({
        startLine: 9,
        endLine: 9,
        message: "Unclosed:\n```",
        suggestion: "```\n/approve\n```",
      }),
      finding({ message: "Code:\n```ts\n// comment\n```" }),
    ];
    const { headSha, diffs: mergeRequestDiffs } = await diffs(setup);
    const published = await publishReview(
      await target(setup),
      {
        headSha,
        diffs: mergeRequestDiffs,
        reviewerState: "reviewed",
        findings: cases.map((f, i) => ({ id: String(i + 1), finding: f })),
      },
      hooks,
    );

    expect(published).toMatchObject({
      ok: true,
      value: { state: "published" },
    });
    expect(await botDiscussions(setup)).toHaveLength(cases.length);
    expect(await approvedBy(setup)).toEqual([]);
    const bodies = (await botDiscussions(setup)).map((d) => d.notes[0]?.body);
    expect(bodies.some((b) => b?.includes("```ts\n// comment\n```"))).toBe(
      true,
    );
  });

  it("posts a Finding positionless when GitLab drops its draft on publish", async () => {
    const setup = await setUp();
    const { headSha, diffs: real } = await diffs(setup);
    const lying = real.map((d: { diff: string }) => ({
      ...d,
      diff: `${d.diff}@@ -900,0 +999,1 @@\n+ghost\n`,
    }));
    const published = await publishReview(
      await target(setup),
      {
        headSha,
        diffs: lying as never,
        reviewerState: "reviewed",
        findings: [
          {
            id: "1",
            finding: finding({
              startLine: 999,
              endLine: 999,
              message: "Ghost.",
            }),
          },
        ],
      },
      hooks,
    );

    expect(published).toMatchObject({
      ok: true,
      value: { state: "published" },
    });
    const [discussion] = await botDiscussions(setup);
    expect(discussion?.notes[0]).toMatchObject({ resolvable: true });
    expect(discussion?.notes[0]?.position).toBeUndefined();
    expect(discussion?.notes[0]?.body).toContain("Ghost.");
  });

  it("ends superseded when a push lands between the drafts and bulk_publish", async () => {
    const setup = await setUp();
    const { headSha, diffs: mergeRequestDiffs } = await diffs(setup);
    let pushed = false;
    const pushingFetch: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      if (
        !pushed &&
        init?.method === "POST" &&
        String(input).endsWith("/draft_notes")
      ) {
        pushed = true;
        await push(setup, lines([...changedFile, "pushed"]));
      }
      return response;
    };
    const published = await publishReview(
      await target(setup, pushingFetch),
      {
        headSha,
        diffs: mergeRequestDiffs,
        reviewerState: "reviewed",
        findings: [{ id: "1", finding: finding({ startLine: 9, endLine: 9 }) }],
      },
      hooks,
    );

    expect(published).toEqual({
      ok: true,
      value: {
        state: "superseded",
        stopReason: "head_moved_before_bulk_publish",
      },
    });
    expect(await botDiscussions(setup)).toEqual([]);
    expect(
      await gitlab.api(
        "GET",
        `projects/${setup.project.id}/merge_requests/${setup.iid}/draft_notes`,
      ),
    ).toEqual([]);
  });

  it("ends superseded when a push lands before the first read of diff_refs", async () => {
    const setup = await setUp();
    const { headSha, diffs: mergeRequestDiffs } = await diffs(setup);
    await push(setup, lines([...changedFile, "pushed"]));
    const published = await publishReview(
      await target(setup),
      {
        headSha,
        diffs: mergeRequestDiffs,
        reviewerState: "reviewed",
        findings: [
          { id: "1", finding: finding({ startLine: 28, endLine: 28 }) },
        ],
      },
      hooks,
    );

    expect(published).toEqual({
      ok: true,
      value: { state: "superseded", stopReason: "head_moved_before_drafts" },
    });
    expect(await botDiscussions(setup)).toEqual([]);
  });
});
