import type { Finding } from "@crunch-it/core";
import { expect } from "vitest";
import type { Scenario } from "../../engine/scenario-model.ts";
import type { GitlabDiscussion } from "../../forge/gitlab.ts";
import {
  botDiscussions,
  finding,
  gitlab,
  headMoved,
  mergeRequestSha,
  runReview,
  type Setup,
  startRunWorker,
  statusNotes,
} from "./merge-request.ts";

export const resolve = (findingId: string, status: "open" | "fixed") => ({
  name: "resolve_finding",
  args: { findingId, status },
});

export type ToolCall = { name: string; args: Record<string, unknown> };

export const scenario = (calls: ToolCall[]): Scenario => ({
  replies: [
    ...(calls.length > 0 ? [{ toolCalls: calls }] : []),
    { text: "done" },
    { text: "Walkthrough." },
  ],
});

/** Runs one review with its own worker and scenario model. */
export async function review(setup: Setup, calls: ToolCall[]) {
  const { stop, model } = await startRunWorker(setup, scenario(calls));
  const run = await runReview(setup);
  await stop();
  expect(run).toEqual({ state: "completed", error: null });
  return { requests: model.requests };
}

export type Row = {
  id: string;
  state: string;
  discussionId: string | null;
  message: string;
  replaces: string | null;
};

export async function findingRows(setup: Setup) {
  return setup.sql<Row[]>`
    select id::text, state, discussion_id as "discussionId", message,
      replaces_finding_id::text as replaces
    from finding where change_request_id = ${setup.changeRequestId} order by id`;
}

export async function findingBy(setup: Setup, message: string) {
  const row = (await findingRows(setup)).find((r) => r.message === message);
  if (!row) throw new Error(`no Finding "${message}"`);
  return row;
}

export async function lastReviewed(setup: Setup) {
  const [row] = await setup.sql<
    { sha: string | null; target: string | null }[]
  >`
    select last_reviewed_sha as sha, last_reviewed_target_branch as target
    from change_request where id = ${setup.changeRequestId}`;
  return row;
}

export const isResolved = (discussion: GitlabDiscussion | undefined) =>
  discussion?.notes[0]?.resolved === true;

export async function discussionOf(setup: Setup, row: Row) {
  return (await botDiscussions(setup)).find((d) => d.id === row.discussionId);
}

/** What the tools answered in the model's second request. */
export function toolResults(requests: { body: unknown }[]) {
  const body = requests[1]?.body as {
    messages?: { role: string; content: unknown }[];
  };
  return (body?.messages ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => String(m.content))
    .join("\n");
}

export async function statusBody(setup: Setup) {
  const [status] = await statusNotes(setup);
  return status?.body ?? "";
}

export async function mergeTargetIntoSource(setup: Setup) {
  const before = await mergeRequestSha(setup.project.id, setup.iid);
  const sync = await gitlab().api<{ iid: number }>(
    "POST",
    `projects/${setup.project.id}/merge_requests`,
    {
      source_branch: setup.project.defaultBranch,
      target_branch: setup.branch,
      title: "Merge the target",
    },
  );
  await expect
    .poll(
      () =>
        gitlab()
          .api(
            "PUT",
            `projects/${setup.project.id}/merge_requests/${sync.iid}/merge`,
          )
          .then(
            () => true,
            () => false,
          ),
      { timeout: 60_000, interval: 500 },
    )
    .toBe(true);
  await headMoved(setup, before);
}

export async function setResolved(setup: Setup, row: Row, resolved: boolean) {
  await gitlab().api(
    "PUT",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/discussions/${row.discussionId}?resolved=${resolved}`,
  );
}

export async function botReviewerState(setup: Setup) {
  const reviewers = await gitlab().api<
    { user: { id: number }; state: string }[]
  >(
    "GET",
    `projects/${setup.project.id}/merge_requests/${setup.iid}/reviewers`,
  );
  return reviewers.find((r) => r.user.id === setup.bot.userId)?.state;
}

export const at = (
  line: number,
  message: string,
  more: Partial<Finding> = {},
) => finding({ startLine: line, endLine: line, message, ...more });
