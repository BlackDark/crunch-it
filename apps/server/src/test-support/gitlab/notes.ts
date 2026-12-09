import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { deriveSigningToken } from "@crunch-it/core";
import { serve } from "@hono/node-server";
import { expect, onTestFinished } from "vitest";
import type { GitlabDiscussion, GitlabNote } from "../../forge/gitlab.ts";
import { webhookApp } from "../../ingress/webhook-route.ts";
import {
  type NoteHost,
  type NoteTiming,
  startNoteWorker,
} from "../../notes/note-worker.ts";
import {
  createScheduler,
  type SchedulerTiming,
} from "../../scheduling/scheduler.ts";
import { accessLevel, uniqueName } from "./fixture.ts";
import { asBot, gitlab, type Setup, setUp, testHost } from "./merge-request.ts";

const masterSecret = "notes-test-master-secret-0123456789";

export const noteSchedulerTiming: SchedulerTiming = {
  windowMs: { push: 500, reply: 4000, command: 0 },
  maxWaitMs: 10_000,
};

export const noteTiming: NoteTiming = {
  claimMs: 10_000,
  pollMs: 200,
  backoffMs: [200, 400],
  maxAttempts: 3,
};

export const noteHost: NoteHost = {
  ...testHost,
  commandOverrides: ["review.minSeverity"],
  replyMinRole: "developer",
};

export type Human = {
  id: number;
  username: string;
  api<T>(method: string, path: string, body?: object): Promise<T>;
};

/** A user acting through an impersonation token, a project member at `level`. */
export async function human(
  setup: Setup,
  level: number | null,
): Promise<Human> {
  const username = uniqueName("human");
  const user = await gitlab().api<{ id: number }>("POST", "users", {
    username,
    name: username,
    email: `${username}@example.com`,
    password: "Xq7c4e1b90d2f6a83e5Zz",
    skip_confirmation: true,
  });
  if (level !== null)
    await gitlab().api("POST", `projects/${setup.project.id}/members`, {
      user_id: user.id,
      access_level: level,
    });
  const { token } = await gitlab().api<{ token: string }>(
    "POST",
    `users/${user.id}/impersonation_tokens`,
    {
      name: "crunch-it-test",
      scopes: ["api"],
      expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000)
        .toISOString()
        .slice(0, 10),
    },
  );
  async function api<T>(method: string, path: string, body?: object) {
    const response = await fetch(`${gitlab().baseUrl}/api/v4/${path}`, {
      method,
      headers: {
        "PRIVATE-TOKEN": token,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok)
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    return (response.status === 204 ? undefined : await response.json()) as T;
  }
  return { id: user.id, username, api };
}

export type NotesSetup = Setup & {
  /** Posts a standalone comment as `author`, waits for its Note event, and returns its discussion. */
  comment(author: Human, body: string): Promise<GitlabDiscussion>;
  reply(author: Human, discussionId: string, body: string): Promise<GitlabNote>;
  discussion(discussionId: string): Promise<GitlabDiscussion>;
  /** Waits until GitLab's Note Hook for `noteId` is stored. */
  delivered(noteId: number): Promise<number>;
  /** Waits until every stored Note event is processed. */
  processed(): Promise<{ id: number; outcome: string | null }[]>;
  /** Waits until GitLab delivered the late events of the merge request's creation, so their Runs exist. */
  mergeRequestEventsSettled(): Promise<void>;
  startNoteWorker(options?: {
    owner?: string;
    fetch?: typeof fetch;
    timing?: NoteTiming;
    host?: Partial<NoteHost>;
  }): ReturnType<typeof startNoteWorker>;
};

/**
 * A merge request on an internal project, so a non-member can comment, with
 * a webhook that GitLab delivers into ingress. Merge request events are
 * opt-in: GitLab may deliver the `open` event after the hook exists and
 * queue an automatic review.
 */
export async function setUpNotes(
  options: Parameters<typeof setUp>[0] & { mergeRequestEvents?: boolean } = {},
): Promise<NotesSetup> {
  const setup = await setUp(options);
  const project = await gitlab().api<{ namespace: { id: number } }>(
    "GET",
    `projects/${setup.project.id}`,
  );
  await gitlab().api("PUT", `groups/${project.namespace.id}`, {
    visibility: "internal",
  });
  await gitlab().api("PUT", `projects/${setup.project.id}`, {
    visibility: "internal",
  });

  const key = { secret: masterSecret, version: 1 };
  const scheduler = createScheduler(noteSchedulerTiming);
  const app = webhookApp({
    sql: setup.sql,
    keyring: { current: key },
    scheduler,
  });
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve(
      { fetch: app.fetch, port: 0, hostname: "0.0.0.0" },
      () => resolve(started),
    );
  });
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const port = (server.address() as AddressInfo).port;
  await gitlab().api("POST", `projects/${setup.project.id}/hooks`, {
    url: `http://host.docker.internal:${port}/webhooks/${setup.projectRowId}`,
    signing_token: deriveSigningToken(key, {
      forgeInstanceId: setup.forgeInstanceId,
      projectId: setup.projectRowId,
    }),
    merge_requests_events: options.mergeRequestEvents === true,
    note_events: true,
    push_events: false,
  });

  const base = `projects/${setup.project.id}/merge_requests/${setup.iid}`;
  const discussion = (discussionId: string) =>
    gitlab().api<GitlabDiscussion>(
      "GET",
      `${base}/discussions/${discussionId}`,
    );
  async function delivered(noteId: number) {
    let id = 0;
    await expect
      .poll(
        async () => {
          const [row] = await setup.sql<{ id: string }[]>`
            select id from event
            where kind = 'note' and (payload->'object_attributes'->>'id')::bigint = ${noteId}`;
          id = Number(row?.id ?? 0);
          return id;
        },
        { timeout: 60_000, interval: 250 },
      )
      .toBeGreaterThan(0);
    return id;
  }
  return {
    ...setup,
    async comment(author, body) {
      const note = await author.api<{ id: number }>("POST", `${base}/notes`, {
        body,
      });
      const all = await gitlab().api<GitlabDiscussion[]>(
        "GET",
        `${base}/discussions?per_page=100`,
      );
      const found = all.find((d) => d.notes.some((n) => n.id === note.id));
      if (!found) throw new Error(`no discussion for note ${note.id}`);
      await delivered(note.id);
      return found;
    },
    async reply(author, discussionId, body) {
      const note = await author.api<GitlabNote>(
        "POST",
        `${base}/discussions/${discussionId}/notes`,
        { body },
      );
      await delivered(note.id);
      return note;
    },
    discussion,
    delivered,
    async mergeRequestEventsSettled() {
      const hookEvents = async () => {
        const [hook] = await gitlab().api<{ id: number }[]>(
          "GET",
          `projects/${setup.project.id}/hooks`,
        );
        return gitlab().api<{ trigger: string }[]>(
          "GET",
          `projects/${setup.project.id}/hooks/${hook?.id}/events?per_page=20`,
        );
      };
      let seen = -1;
      for (let quiet = 0; quiet < 8; ) {
        await sleep(250);
        const count = (await hookEvents()).filter(
          (e) => e.trigger === "merge_request_hooks",
        ).length;
        quiet = count === seen ? quiet + 1 : 0;
        seen = count;
      }
    },
    async processed() {
      let rows: { id: number; outcome: string | null }[] = [];
      await expect
        .poll(
          async () => {
            rows = (
              await setup.sql<{ id: string; outcome: string | null }[]>`
                select id, outcome from event where kind = 'note' order by id`
            ).map((r) => ({ id: Number(r.id), outcome: r.outcome }));
            return rows.every((r) => r.outcome !== null);
          },
          { timeout: 60_000, interval: 250 },
        )
        .toBe(true);
      return rows;
    },
    startNoteWorker(workerOptions = {}) {
      const worker = startNoteWorker({
        sql: setup.sql,
        owner: workerOptions.owner ?? "n1",
        forge: {
          env: { BOT_TOKEN: setup.bot.token },
          fetch: workerOptions.fetch,
        },
        scheduler,
        host: { ...noteHost, ...workerOptions.host },
        timing: workerOptions.timing ?? noteTiming,
      });
      onTestFinished(() => worker.stop());
      return worker;
    },
  };
}

export { accessLevel };

export async function botReplies(setup: NotesSetup, discussionId: string) {
  const discussion = await setup.discussion(discussionId);
  return discussion.notes.filter((n) => n.author.id === setup.bot.userId);
}

export async function botThread(setup: NotesSetup, body = "A Finding.") {
  const created = await asBot(setup).createDiscussion(
    setup.project.id,
    setup.iid,
    body,
  );
  if (!created.ok) throw new Error(created.error);
  return created.value;
}

export async function runCount(setup: NotesSetup) {
  const [row] = await setup.sql<{ count: number }[]>`
    select count(*)::int as count from run`;
  return row?.count ?? 0;
}

export const mention = (setup: NotesSetup, text: string) =>
  `@${setup.bot.username} ${text}`;
