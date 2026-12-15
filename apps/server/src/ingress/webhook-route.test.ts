import { readFile } from "node:fs/promises";
import {
  deriveSigningToken,
  signWebhook,
  type WebhookKeyring,
} from "@crunch-it/core";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { type ProjectSetup, seedProject } from "../test-support/project.ts";
import {
  ignored,
  noteEventChannel,
  type ScheduledEvent,
  webhookApp,
} from "./webhook-route.ts";

const keyring: WebhookKeyring = {
  current: { secret: "current-master-secret-of-32-chars-min", version: 2 },
  previous: { secret: "previous-master-secret-of-32-chars-mi", version: 1 },
};

const connections: postgres.Sql[] = [];
afterEach(async () => {
  for (const sql of connections.splice(0)) await sql.end();
});

async function fixture(name: string) {
  return readFile(
    new URL(`../test-support/gitlab/fixtures/${name}.json`, import.meta.url),
    "utf8",
  );
}

async function ingress(setup: ProjectSetup = {}) {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  connections.push(sql);

  const { forgeInstanceId, projectId, groupId } = await seedProject(sql, setup);

  const scheduled: ScheduledEvent[] = [];
  const app = webhookApp({
    sql,
    keyring,
    scheduler: {
      async mergeRequestEventStored(_tx, event) {
        scheduled.push(event);
      },
    },
  });

  let deliveries = 0;
  async function deliver(
    body: string,
    options: {
      path?: string;
      id?: string;
      timestamp?: number;
      secret?: WebhookKeyring["current"];
      /** Signs with the group's token and posts to the group route. */
      asGroup?: boolean;
    } = {},
  ) {
    const id = options.id ?? `msg_${++deliveries}`;
    const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
    const token = deriveSigningToken(
      options.secret ?? keyring.current,
      options.asGroup && groupId !== undefined
        ? { forgeInstanceId, groupId }
        : { forgeInstanceId, projectId },
    );
    const path =
      options.asGroup && groupId !== undefined
        ? `/webhooks/groups/${groupId}`
        : `/webhooks/${projectId}`;
    return app.request(options.path ?? path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signWebhook(token, { id, timestamp, body }),
      },
      body,
    });
  }

  async function events() {
    return sql<
      {
        kind: string;
        deliveryId: string;
        outcome: string | null;
        processed: boolean;
        iid: number;
      }[]
    >`
      select e.kind, e.delivery_id as "deliveryId", e.outcome,
             e.processed_at is not null as processed, cr.iid::int as iid
      from event e join change_request cr on cr.id = e.change_request_id
      where e.project_id = ${projectId}
      order by e.id`;
  }

  return { sql, app, projectId, groupId, deliver, events, scheduled };
}

describe("POST /webhooks/:project", () => {
  it("stores an opened merge request as a scheduled event", async () => {
    const { deliver, events, scheduled } = await ingress();

    const response = await deliver(await fixture("merge-request-open"));

    expect(response.status).toBe(200);
    expect(await events()).toEqual([
      {
        kind: "merge_request",
        deliveryId: "msg_1",
        outcome: "scheduled",
        processed: true,
        iid: 1,
      },
    ]);
    expect(scheduled).toEqual([expect.objectContaining({ trigger: "review" })]);
  });

  it.each([
    ["merge-request-reopen", "reopen"],
    ["merge-request-update-push", "review"],
    ["merge-request-update-draft-to-ready", "review"],
    ["merge-request-update-target-branch", "review"],
    ["merge-request-merge", "cleanup"],
    ["merge-request-close", "cleanup"],
  ])("%s schedules a %s", async (name, trigger) => {
    const { deliver, events, scheduled } = await ingress();

    expect((await deliver(await fixture(name))).status).toBe(200);

    expect(await events()).toEqual([
      expect.objectContaining({
        kind: "merge_request",
        outcome: "scheduled",
        processed: true,
      }),
    ]);
    expect(scheduled).toEqual([expect.objectContaining({ trigger })]);
  });

  it.each([
    ["merge-request-update-labels", {}],
    ["merge-request-update-reviewers", {}],
    ["merge-request-update-all-threads-resolved", {}],
    ["merge-request-update-on-close", {}],
    ["merge-request-update-on-reopen", {}],
    ["merge-request-update-reviewer-state", { externalId: 15, botUserId: 37 }],
    ["note-merge-request-edit", {}],
    ["note-merge-request-reply-to-individual-note", {}],
    ["note-issue", {}],
    ["note-commit", {}],
  ])("%s stores nothing", async (name, setup) => {
    const { deliver, events, scheduled } = await ingress(setup);

    expect((await deliver(await fixture(name))).status).toBe(200);

    expect(await events()).toEqual([]);
    expect(scheduled).toEqual([]);
  });

  it("drops a Bot User's merge request event before touching the change request", async () => {
    const { sql, deliver } = await ingress({ externalId: 15, botUserId: 37 });

    await deliver(await fixture("merge-request-update-reviewer-state"));

    expect(await sql`select id from change_request`).toEqual([]);
  });

  it("stores nothing for a system note", async () => {
    const { deliver, events } = await ingress();
    const note = JSON.parse(await fixture("note-merge-request-individual"));
    note.object_attributes.system = true;

    expect((await deliver(JSON.stringify(note))).status).toBe(200);

    expect(await events()).toEqual([]);
  });

  it("stores going back to draft as ignored and records the draft flag", async () => {
    const { sql, deliver, events, scheduled } = await ingress();

    await deliver(await fixture("merge-request-open"));
    await deliver(await fixture("merge-request-update-ready-to-draft"));

    expect((await events())[1]).toEqual(
      expect.objectContaining({ outcome: "ignored", processed: true }),
    );
    expect(scheduled).toHaveLength(1);
    expect(await sql`select draft from change_request`).toEqual([
      { draft: true },
    ]);
  });

  it("updates the change request from a merge request payload", async () => {
    const { sql, deliver } = await ingress();

    await deliver(await fixture("merge-request-open"));
    await deliver(await fixture("merge-request-update-target-branch"));

    expect(
      await sql`
        select iid::int, author_id::int as "authorId", source_branch as "sourceBranch",
               target_branch as "targetBranch", state, draft
        from change_request`,
    ).toEqual([
      {
        iid: 1,
        authorId: 18,
        sourceBranch: "feature",
        targetBranch: "release",
        state: "opened",
        draft: false,
      },
    ]);
  });

  it.each([
    "note-merge-request-individual",
    "note-merge-request-discussion-start",
    "note-merge-request-discussion-reply",
    "note-merge-request-diff",
  ])("%s is stored unprocessed with a NOTIFY", async (name) => {
    const { sql, deliver, events, scheduled } = await ingress();
    const notified: string[] = [];
    const listener = await sql.listen(noteEventChannel, (payload) => {
      notified.push(payload);
    });

    expect((await deliver(await fixture(name))).status).toBe(200);

    const [stored] = await sql<{ id: string }[]>`select id::text from event`;
    await expect.poll(() => notified).toEqual([stored?.id]);
    await listener.unlisten();
    expect(await events()).toEqual([
      expect.objectContaining({
        kind: "note",
        outcome: null,
        processed: false,
        iid: 1,
      }),
    ]);
    expect(scheduled).toEqual([]);
  });

  describe("the Change Request title", () => {
    const titled = async (name: string, title: string) => {
      const payload = JSON.parse(await fixture(name));
      if (payload.object_kind === "note") payload.merge_request.title = title;
      else payload.object_attributes.title = title;
      return JSON.stringify(payload);
    };
    const title = async (sql: postgres.Sql) =>
      (
        await sql<{ title: string | null }[]>`select title from change_request`
      )[0]?.title;

    it("follows a title changed on GitLab, also by an edit that stores no event", async () => {
      const { sql, deliver, events } = await ingress();

      await deliver(await titled("merge-request-open", "First"));
      await deliver(await titled("merge-request-update-labels", "Renamed"));

      expect(await title(sql)).toBe("Renamed");
      expect(await events()).toHaveLength(1);
    });

    it("comes from a comment when the comment is the first delivery", async () => {
      const { sql, deliver } = await ingress();

      await deliver(
        await titled("note-merge-request-individual", "From a note"),
      );

      expect(await title(sql)).toBe("From a note");
    });

    it("is not brought back by a late comment with an old title", async () => {
      const { sql, deliver } = await ingress();

      await deliver(await titled("merge-request-open", "Current"));
      await deliver(await titled("note-merge-request-diff", "Old"));

      expect(await title(sql)).toBe("Current");
    });
  });

  describe("the Change Request author", () => {
    const author = async (sql: postgres.Sql) =>
      (
        await sql<
          { author: string | null }[]
        >`select author_username as author from change_request`
      )[0]?.author;

    it("comes from a delivery the author sent", async () => {
      const { sql, deliver } = await ingress();

      await deliver(await fixture("merge-request-open"));

      expect(await author(sql)).toBe("alice");
    });

    it("comes from the author's comment when it is the first delivery", async () => {
      const { sql, deliver } = await ingress();

      await deliver(await fixture("note-merge-request-individual"));

      expect(await author(sql)).toBe("alice");
    });

    it("never comes from somebody else's comment", async () => {
      const { sql, deliver } = await ingress();

      await deliver(await fixture("note-merge-request-diff"));
      expect(await author(sql)).toBeNull();
      await deliver(await fixture("merge-request-open"));
      await deliver(await fixture("note-merge-request-diff"));

      expect(await author(sql)).toBe("alice");
    });
  });

  it("a note inserts a shell change request and never overwrites one", async () => {
    const { sql, deliver } = await ingress();
    const changeRequests = () => sql`
      select iid::int, author_id::int as "authorId", target_branch as "targetBranch"
      from change_request`;

    await deliver(await fixture("note-merge-request-individual"));
    expect(await changeRequests()).toEqual([
      { iid: 1, authorId: null, targetBranch: null },
    ]);

    await deliver(await fixture("merge-request-update-target-branch"));
    await deliver(await fixture("note-merge-request-diff"));
    expect(await changeRequests()).toEqual([
      { iid: 1, authorId: 18, targetBranch: "release" },
    ]);
  });

  it("a redelivery creates no second row", async () => {
    const { deliver, events, scheduled } = await ingress();
    const open = await fixture("merge-request-open");
    const note = await fixture("note-merge-request-individual");

    for (const _ of [1, 2]) {
      expect((await deliver(open, { id: "msg_open" })).status).toBe(200);
      expect((await deliver(note, { id: "msg_note" })).status).toBe(200);
    }

    expect((await events()).map((row) => row.deliveryId)).toEqual([
      "msg_open",
      "msg_note",
    ]);
    expect(scheduled).toHaveLength(1);
  });

  it("accepts a signature made with the previous master secret", async () => {
    const { deliver, events } = await ingress();

    const response = await deliver(await fixture("merge-request-open"), {
      secret: keyring.previous,
    });

    expect(response.status).toBe(200);
    expect(await events()).toHaveLength(1);
  });

  describe("rejects and stores nothing", () => {
    const now = () => Math.floor(Date.now() / 1000);

    it.each([
      [
        "a signature from an unknown secret",
        401,
        { secret: { secret: "x".repeat(32), version: 2 } },
      ],
      ["a timestamp 6 minutes old", 401, { timestamp: now() - 6 * 60 }],
      ["a timestamp 6 minutes ahead", 401, { timestamp: now() + 6 * 60 }],
      ["an unknown project", 404, { path: "/webhooks/999999" }],
    ])("%s", async (_, status, options) => {
      const { deliver, events } = await ingress();

      const response = await deliver(
        await fixture("merge-request-open"),
        options,
      );

      expect(response.status).toBe(status);
      expect(await events()).toEqual([]);
    });

    it("a secret token, with a hint to use the signing token field and without the token's value", async () => {
      const { app, projectId, events } = await ingress();
      const logged = vi.spyOn(console, "error");
      const secret = "whsec_the-value-that-must-not-leak";

      const response = await app.request(`/webhooks/${projectId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-gitlab-token": secret,
        },
        body: await fixture("merge-request-open"),
      });

      expect(response.status).toBe(401);
      const text = await response.text();
      expect(text).toBe(
        "secret token sent, expected a signing token: put the crunch-it webhook token value into the hook's Signing token field and clear Secret token",
      );
      expect(text).not.toContain(secret);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(secret);
      expect(await events()).toEqual([]);
    });

    it("a disabled project", async () => {
      const { deliver, events } = await ingress({ enabled: false });

      expect((await deliver(await fixture("merge-request-open"))).status).toBe(
        404,
      );
      expect(await events()).toEqual([]);
    });

    it("a payload that names another project", async () => {
      const { deliver, events } = await ingress({ externalId: 9 });

      expect((await deliver(await fixture("merge-request-open"))).status).toBe(
        400,
      );
      expect(await events()).toEqual([]);
    });

    it("a body over 1 MB", async () => {
      const { deliver, events } = await ingress();
      const payload = JSON.parse(await fixture("merge-request-open"));
      payload.padding = "x".repeat(1024 * 1024);

      const response = await deliver(JSON.stringify(payload));

      expect(response.status).toBe(413);
      expect(await events()).toEqual([]);
    });
  });
});

describe("POST /webhooks/groups/:group", () => {
  it("stores an event of a Project the group covers, as its own hook would", async () => {
    const { deliver, events, scheduled } = await ingress({ group: {} });

    const response = await deliver(await fixture("merge-request-open"), {
      asGroup: true,
    });

    expect(response.status).toBe(200);
    expect(await events()).toEqual([
      expect.objectContaining({ kind: "merge_request", outcome: "scheduled" }),
    ]);
    expect(scheduled).toEqual([expect.objectContaining({ trigger: "review" })]);
  });

  it("stores a comment of a covered Project", async () => {
    const { deliver, events } = await ingress({ group: {} });

    await deliver(await fixture("merge-request-open"), { asGroup: true });
    await deliver(await fixture("note-merge-request-individual"), {
      asGroup: true,
    });

    expect((await events()).map((row) => row.kind)).toEqual([
      "merge_request",
      "note",
    ]);
  });

  it.each([
    [
      "a Project not onboarded yet",
      { group: {}, externalId: 9 },
      ignored.notInGroup,
    ],
    ["a Project with its own hook", {}, ignored.notInGroup],
    ["a disabled Project", { group: {}, enabled: false }, ignored.disabled],
  ])("answers 200 and stores nothing for %s", async (_, setup, reason) => {
    const { deliver, events, sql } = await ingress({ group: {}, ...setup });
    if (!("group" in setup))
      await sql`update project set group_id = null, register_webhook = true`;

    const response = await deliver(await fixture("merge-request-open"), {
      asGroup: true,
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(reason);
    expect(await events()).toEqual([]);
  });

  it("rejects a Project's token, a disabled group and an unknown group", async () => {
    const own = await ingress({ group: {} });
    const projectSigned = await own.deliver(
      await fixture("merge-request-open"),
      { path: `/webhooks/groups/${own.groupId}` },
    );
    expect(projectSigned.status).toBe(401);
    expect(
      (
        await own.deliver(await fixture("merge-request-open"), {
          asGroup: true,
          path: "/webhooks/groups/999999",
        })
      ).status,
    ).toBe(404);
    expect(await own.events()).toEqual([]);

    const off = await ingress({ group: { enabled: false } });
    const disabled = await off.deliver(await fixture("merge-request-open"), {
      asGroup: true,
    });
    expect(disabled.status).toBe(404);
    expect(await off.events()).toEqual([]);
  });

  it("ignores a covered Project's own hook, so an old one left in place reviews nothing twice", async () => {
    const { deliver, events } = await ingress({ group: {} });

    const response = await deliver(await fixture("merge-request-open"));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(ignored.coveredByGroup);
    expect(await events()).toEqual([]);
  });
});
