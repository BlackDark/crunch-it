import { providerIdOf, trimSlashes } from "@crunch-it/core";
import { Hono } from "hono";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { viewerOf, visibleProjects } from "./access.ts";
import { webApi } from "./api.ts";
import { webAuth } from "./auth.ts";

const publicUrl = "https://crunch-it.example.com";
const authSecret = "s".repeat(32);

type FakeGitlab = {
  baseUrl: string;
  /** Access level of user 77 per Project external id; absent is 404. */
  roles: Map<number, number>;
  /** Project external ids whose member lookup answers 500. */
  failing: Set<number>;
  /** Access level of user 77 per group path; absent is 404. */
  groupRoles: Map<string, number>;
  /** Group paths the Bot User cannot read: 403. */
  hiddenGroups: Set<string>;
  memberCalls: number;
  tokenRequests: URLSearchParams[];
};

/** OAuth token and user endpoints, and member lookups for the Bot User. */
async function fakeGitlab(): Promise<FakeGitlab> {
  const state = {
    roles: new Map<number, number>(),
    failing: new Set<number>(),
    groupRoles: new Map<string, number>(),
    hiddenGroups: new Set<string>(),
    memberCalls: 0,
    tokenRequests: [] as URLSearchParams[],
  };
  const app = new Hono()
    .post("/oauth/token", async (c) => {
      const body = new URLSearchParams(await c.req.text());
      state.tokenRequests.push(body);
      if (body.get("code") !== "good")
        return c.json({ error: "invalid_grant" }, 400);
      return c.json({
        access_token: "user-token",
        token_type: "Bearer",
        expires_in: 7200,
        refresh_token: "user-refresh",
        scope: "read_user",
      });
    })
    .get("/api/v4/user", (c) =>
      c.req.header("authorization") === "Bearer user-token"
        ? c.json({
            id: 77,
            username: "ada",
            name: "Ada Lovelace",
            avatar_url: "https://gitlab.test/ada.png",
          })
        : c.json({ message: "401 Unauthorized" }, 401),
    )
    .get("/api/v4/projects/:id/members/all/:user", (c) => {
      state.memberCalls++;
      if (c.req.header("private-token") !== "bot-token")
        return c.json({ message: "401" }, 401);
      if (state.failing.has(Number(c.req.param("id"))))
        return c.json({ message: "500" }, 500);
      const level = state.roles.get(Number(c.req.param("id")));
      if (c.req.param("user") !== "77" || level === undefined)
        return c.json({ message: "404 Not found" }, 404);
      return c.json({ id: 77, username: "ada", access_level: level });
    })
    .get("/api/v4/groups/:group/members/all/:user", (c) => {
      if (c.req.header("private-token") !== "bot-token")
        return c.json({ message: "401" }, 401);
      const group = decodeURIComponent(c.req.param("group"));
      if (state.hiddenGroups.has(group))
        return c.json({ message: "403 Forbidden" }, 403);
      const level = state.groupRoles.get(group);
      if (c.req.param("user") !== "77" || level === undefined)
        return c.json({ message: "404 Not found" }, 404);
      return c.json({ id: 77, username: "ada", access_level: level });
    });
  const server = Bun.serve({
    fetch: app.fetch,
    port: 0,
    hostname: "127.0.0.1",
  });
  onTestFinished(() => server.stop(true));
  return Object.assign(state, { baseUrl: `http://127.0.0.1:${server.port}/` });
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function setup(
  options: { admins?: string[]; now?: Date; showAuthors?: boolean } = {},
) {
  const gitlab = await fakeGitlab();
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 3, onnotice: () => {} });
  const authSql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  onTestFinished(async () => {
    await authSql.end();
    await sql.end();
  });
  const [forge] = await sql<{ id: string }[]>`
    insert into forge_instance (kind, base_url)
    values ('gitlab', ${trimSlashes(gitlab.baseUrl)}) returning id`;
  const forgeInstanceId = Number(forge?.id);
  const [credential] = await sql<{ id: string }[]>`
    insert into forge_credential (forge_instance_id, name, secret_ref)
    values (${forgeInstanceId}, 'bot', 'BOT_TOKEN') returning id`;
  const projects: Record<string, number> = {};
  for (const [externalId, path] of [
    [8, "acme/app"],
    [9, "acme/infra"],
    [10, "other/secret"],
  ] as const) {
    const [row] = await sql<{ id: string }[]>`
      insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
      values (${forgeInstanceId}, ${credential?.id ?? 0}, ${externalId}, ${path}, false)
      returning id`;
    projects[path] = Number(row?.id);
  }
  const host = {
    publicUrl,
    authSecret,
    forges: [
      {
        kind: "gitlab" as const,
        baseUrl: gitlab.baseUrl,
        credentials: { bot: { tokenEnv: "BOT_TOKEN" } },
        groups: [],
        projects: [],
        oauth: {
          clientId: "client",
          clientSecretEnv: "OAUTH_SECRET",
          admins: options.admins ?? [],
        },
      },
    ],
    budgets: {
      maxFiles: 300,
      maxLines: 20_000,
      maxBytes: 2_000_000,
      maxTokens: 1_000_000,
      maxCostUsd: 5,
      replyMaxTokens: 500_000,
      replyMaxTurns: 8,
      rawDiffMaxBytes: 1,
      dailyCostUsd: 50,
      dailyTokens: 50_000_000,
      hourlyRuns: 20,
      hourlyCostUsd: 20,
    },
    learningCaps: { maxActive: 50, maxActiveBytes: 8192, maxPending: 20 },
    allowedContextRefs: [],
    prompts: { review: "/etc/crunch-it/review.md" },
    webAllowed: false,
    webTools: [],
    approvalAllowed: false,
    learningsAllowed: false,
    commandOverrides: ["review.minSeverity" as const],
    models: {
      review: {
        baseUrl: "https://llm.internal.example/v1",
        model: "review-model",
        apiKeyEnv: "LLM_KEY",
        contextWindow: 128_000,
        maxTokens: 8_192,
        thinking: "off" as const,
      },
      summary: {
        provider: "anthropic",
        model: "summary-model",
        apiKeyEnv: "ANTHROPIC_KEY",
        thinking: "off" as const,
      },
    },
    showAuthors: options.showAuthors ?? false,
  };
  const env = { BOT_TOKEN: "bot-token", OAUTH_SECRET: "secret" };
  const auth = webAuth({ sql: authSql, host, env });
  const app = webApi({
    sql,
    auth,
    host,
    forge: { env },
    now: options.now ? () => options.now as Date : undefined,
  });
  return { app, sql, gitlab, projects, forgeInstanceId, host, env };
}

const providerId = (s: Setup) => providerIdOf(s.gitlab.baseUrl);

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

/** Runs the OAuth dance with the fake Forge and returns the session cookie. */
async function signIn(s: Setup, code = "good") {
  const start = await s.app.request("/api/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json", origin: publicUrl },
    body: JSON.stringify({ provider: providerId(s), callbackURL: "/" }),
  });
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const authorize = new URL(url);
  const callback = await s.app.request(
    `/api/auth/callback/${providerId(s)}?code=${code}&state=${authorize.searchParams.get("state")}`,
    { headers: { cookie: cookiesOf(start) } },
  );
  return { authorize, callback, cookie: cookiesOf(callback) };
}

const get = (s: Setup, path: string, cookie: string) =>
  s.app.request(path, { headers: { cookie } });

const post = (s: Setup, path: string, cookie: string, origin = publicUrl) =>
  s.app.request(path, { method: "POST", headers: { cookie, origin } });

const send = (
  s: Setup,
  method: "POST" | "PUT",
  path: string,
  cookie: string,
  body: object,
) =>
  s.app.request(path, {
    method,
    headers: { cookie, origin: publicUrl, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("web sign-in", () => {
  it("lists one provider per Forge with an OAuth client", async () => {
    const s = await setup();
    const response = await s.app.request("/api/providers");
    expect(await response.json()).toEqual([
      {
        id: providerId(s),
        kind: "gitlab",
        label: new URL(s.gitlab.baseUrl).host,
      },
    ]);
    expect(providerId(s)).toMatch(/^127-0-0-1-\d+$/);
  });

  it("signs in through the Forge with PKCE and read_user only", async () => {
    const s = await setup();
    const { authorize, callback, cookie } = await signIn(s);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(
      `${s.gitlab.baseUrl}oauth/authorize`,
    );
    expect(authorize.searchParams.get("scope")).toBe("read_user");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      `${publicUrl}/api/auth/callback/${providerId(s)}`,
    );
    expect(s.gitlab.tokenRequests[0]?.get("code_verifier")).toBeTruthy();
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/");
    const me = await get(s, "/api/me", cookie);
    expect(await me.json()).toEqual({
      username: "ada",
      name: "Ada Lovelace",
      image: "https://gitlab.test/ada.png",
      forge: trimSlashes(s.gitlab.baseUrl),
      admin: false,
      showAuthors: false,
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
    });
  });

  it("keeps no Forge token after sign-in", async () => {
    const s = await setup();
    await signIn(s);
    const accounts = await s.sql`
      select access_token, refresh_token, id_token, account_id from auth_account`;
    expect(accounts).toEqual([
      {
        access_token: null,
        refresh_token: null,
        id_token: null,
        account_id: "77",
      },
    ]);
  });

  it("refuses a failed code exchange and requests without a session", async () => {
    const s = await setup();
    const { cookie } = await signIn(s, "bad");
    expect((await get(s, "/api/me", cookie)).status).toBe(401);
    expect((await get(s, "/api/projects", "")).status).toBe(401);
  });

  it("keeps the username the Forge gave, which admin matching relies on", async () => {
    const s = await setup();
    const { cookie } = await signIn(s);
    const update = await s.app.request("/api/auth/update-user", {
      method: "POST",
      headers: {
        cookie,
        origin: publicUrl,
        "content-type": "application/json",
      },
      body: JSON.stringify({ username: "root" }),
    });
    expect(update.status).toBe(404);
    expect(
      ((await (await get(s, "/api/me", cookie)).json()) as { username: string })
        .username,
    ).toBe("ada");
  });

  it("signs out", async () => {
    const s = await setup();
    const { cookie } = await signIn(s);
    const out = await s.app.request("/api/auth/sign-out", {
      method: "POST",
      headers: { cookie, origin: publicUrl },
    });
    expect(out.status).toBe(200);
    expect((await get(s, "/api/me", cookie)).status).toBe(401);
  });
});

describe("web Project visibility", () => {
  it("shows the Projects where the Bot User reads Reporter or more", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40).set(9, 20).set(10, 10);
    const { cookie } = await signIn(s);
    const response = await get(s, "/api/projects", cookie);
    expect(await response.json()).toEqual([
      {
        id: s.projects["acme/app"],
        path: "acme/app",
        accessLevel: 40,
        canEdit: true,
      },
      {
        id: s.projects["acme/infra"],
        path: "acme/infra",
        accessLevel: 20,
        canEdit: false,
      },
    ]);
  });

  it("reads the Forge once per ten minutes and again after sign-in", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 30);
    const { cookie } = await signIn(s);
    await get(s, "/api/projects", cookie);
    await get(s, "/api/projects", cookie);
    expect(s.gitlab.memberCalls).toBe(3);
    await signIn(s);
    await get(s, "/api/projects", cookie);
    expect(s.gitlab.memberCalls).toBe(6);
  });

  it("survives parallel requests that each read the Projects again", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40).set(9, 20);
    const { cookie } = await signIn(s);
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => get(s, "/api/projects", cookie)),
    );
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const [count] = await s.sql<{ n: number }[]>`
      select count(*)::int as n from web_project_access`;
    expect(count?.n).toBe(2);
  });

  it("drops a revoked Project although another Project's lookup fails", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 30).set(9, 30);
    const { cookie } = await signIn(s);
    await get(s, "/api/projects", cookie);
    s.gitlab.roles.delete(8);
    s.gitlab.failing.add(9);
    await s.sql`update auth_user set access_checked_at = now() - interval '1 hour'`;
    const response = await get(s, "/api/projects", cookie);
    const paths = ((await response.json()) as { path: string }[]).map(
      (p) => p.path,
    );
    expect(paths).toEqual(["acme/infra"]);
    const calls = s.gitlab.memberCalls;
    await get(s, "/api/projects", cookie);
    expect(s.gitlab.memberCalls).toBeGreaterThan(calls);
  });

  it("shares one in-flight access refresh across concurrent requests for the same user", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 30);
    const { cookie } = await signIn(s);
    const before = s.gitlab.memberCalls;
    const responses = await Promise.all([
      get(s, "/api/projects", cookie),
      get(s, "/api/projects", cookie),
      get(s, "/api/projects", cookie),
    ]);
    for (const r of responses) expect(r.status).toBe(200);
    // Three enabled projects in setup -> one refresh makes 3 Forge calls, not 9.
    expect(s.gitlab.memberCalls - before).toBe(3);
  });

  it("joins a refresh whose read number is stored but not yet known to it", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 30);
    await signIn(s);
    const [user] = await s.sql<{ id: string }[]>`select id from auth_user`;
    const viewer = await viewerOf(s, user?.id ?? "");
    if (!viewer) throw new Error("no viewer");
    const begun = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    let looked = Promise.withResolvers<void>();
    // Holds the reply to the first refresh's read number until a second caller has read it.
    const sql = new Proxy(s.sql, {
      apply(target, thisArg, args: Parameters<typeof s.sql>) {
        const query = Reflect.apply(target, thisArg, args);
        const text = String(args[0]);
        if (text.includes("set access_reads_begun"))
          return query.then(async (rows: unknown) => {
            begun.resolve();
            await reply.promise;
            return rows;
          });
        if (text.includes('as "readsBegun"'))
          return query.then((rows: unknown) => {
            looked.resolve();
            return rows;
          });
        return query;
      },
    });
    const deps = { sql, host: s.host, forge: { env: s.env } };
    const calls = s.gitlab.memberCalls;
    const first = visibleProjects(deps, viewer);
    await begun.promise;
    looked = Promise.withResolvers<void>();
    const joined = visibleProjects(deps, viewer);
    await looked.promise;
    reply.resolve();
    expect(await joined).toEqual(await first);
    expect(s.gitlab.memberCalls - calls).toBe(3);
  });

  it("fences out a pre-sign-in refresh that finishes after re-sign-in before the next request", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 30);
    await signIn(s);
    const [user] = await s.sql<{ id: string }[]>`select id from auth_user`;
    const viewer = await viewerOf(s, user?.id ?? "");
    if (!viewer) throw new Error("no viewer");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let captured = () => {};
    const firstLookupDone = new Promise<void>((resolve) => {
      captured = resolve;
    });
    let calls = 0;
    const staleRefresh = visibleProjects(
      {
        sql: s.sql,
        host: s.host,
        forge: {
          env: s.env,
          fetch: async (...args) => {
            const n = ++calls;
            const res = await fetch(...args);
            if (n === 1) {
              captured();
              await gate;
            }
            return res;
          },
        },
      },
      viewer,
    );
    await firstLookupDone;
    // Membership is revoked and the user signs in again while staleRefresh is in flight.
    s.gitlab.roles.delete(8);
    const { cookie } = await signIn(s);
    // The older refresh finishes BEFORE the next request arrives.
    release();
    await staleRefresh;
    // The next request must not see the stale Reporter access.
    const response = await get(s, "/api/projects", cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  it.each([
    ["completes", false],
    ["leaves a Project unanswered", true],
  ])(
    "keeps a newer read that %s when an older one finishes last, whatever the clocks say",
    async (_, partial) => {
      const s = await setup();
      s.gitlab.roles.set(8, 30);
      await signIn(s);
      const [user] = await s.sql<{ id: string }[]>`select id from auth_user`;
      const viewer = await viewerOf(s, user?.id ?? "");
      if (!viewer) throw new Error("no viewer");
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let blocked = () => {};
      const asking = new Promise<void>((resolve) => {
        blocked = resolve;
      });
      // The older read runs on a replica whose clock is a minute ahead.
      const t0 = new Date();
      const older = visibleProjects(
        {
          sql: s.sql,
          host: s.host,
          forge: {
            env: s.env,
            fetch: async (...args) => {
              blocked();
              await gate;
              return fetch(...args);
            },
          },
        },
        viewer,
        new Date(t0.getTime() + 60_000),
      );
      await asking;
      s.gitlab.roles.delete(8);
      if (partial) s.gitlab.failing.add(9);
      const newer = await visibleProjects(
        { sql: s.sql, host: s.host, forge: { env: s.env } },
        viewer,
        t0,
      );
      expect(newer).toEqual([]);
      s.gitlab.roles.set(8, 30);
      s.gitlab.failing.clear();
      release();
      expect(await older).toEqual([]);
    },
  );

  it("shows an admin every enabled Project without asking the Forge", async () => {
    const s = await setup({ admins: ["ADA"] });
    await s.sql`update project set enabled = false where path = 'other/secret'`;
    const { cookie } = await signIn(s);
    const response = await get(s, "/api/projects", cookie);
    const paths = ((await response.json()) as { path: string }[]).map(
      (p) => p.path,
    );
    expect(paths).toEqual(["acme/app", "acme/infra"]);
    expect(s.gitlab.memberCalls).toBe(0);
  });
});

describe("web Project settings", () => {
  it("shows a Maintainer the effective settings without endpoints, secrets, variable names or host paths", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const { cookie } = await signIn(s);
    const response = await get(
      s,
      `/api/projects/${s.projects["acme/app"]}/settings`,
      cookie,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      models: [
        { role: "review", model: "review-model" },
        { role: "summary", model: "summary-model" },
      ],
      prompts: ["review"],
      notices: [],
    });
    expect(body.settings).toContainEqual(
      expect.objectContaining({
        key: "review.maxFindings",
        value: 20,
        source: { kind: "default" },
      }),
    );
    const text = JSON.stringify(body);
    for (const hidden of [
      "llm.internal",
      "LLM_KEY",
      "ANTHROPIC_KEY",
      "BOT_TOKEN",
      "bot-token",
      "/etc/crunch-it",
    ])
      expect(text).not.toContain(hidden);
  });

  it("refuses a Reporter, and answers 404 for a Project the viewer cannot see", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 20);
    const { cookie } = await signIn(s);
    const reporter = await get(
      s,
      `/api/projects/${s.projects["acme/app"]}/settings`,
      cookie,
    );
    expect(reporter.status).toBe(403);
    expect(await reporter.json()).not.toHaveProperty("settings");
    const hidden = await get(
      s,
      `/api/projects/${s.projects["other/secret"]}/settings`,
      cookie,
    );
    expect(hidden.status).toBe(404);
  });

  it("gives a general error, never the variable's name, when the Project's credential is missing", async () => {
    const s = await setup({ admins: ["ADA"] });
    delete (s.env as Record<string, string | undefined>).BOT_TOKEN;
    const { cookie } = await signIn(s);
    const response = await get(
      s,
      `/api/projects/${s.projects["acme/app"]}/settings`,
      cookie,
    );
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("BOT_TOKEN");
  });
});

async function seedLearning(
  s: Setup,
  values: { project?: string; group?: string; state: string; text?: string },
) {
  const [row] = await s.sql<{ id: number }[]>`
    insert into learning (forge_instance_id, scope, project_id, group_path, text, state, source, author)
    values (${s.forgeInstanceId}, ${values.group ? "group" : "project"},
      ${values.project ? (s.projects[values.project] ?? null) : null},
      ${values.group ?? null}, ${values.text ?? "Use tabs"}, ${values.state}, 'command', 'bob')
    returning id::int`;
  return row?.id ?? 0;
}

describe("web Learnings", () => {
  it("lists the Learnings of visible Projects and of the groups above them", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const own = await seedLearning(s, {
      project: "acme/app",
      state: "pending",
    });
    const group = await seedLearning(s, { group: "acme", state: "active" });
    await seedLearning(s, { project: "other/secret", state: "active" });
    await seedLearning(s, { group: "other", state: "active" });
    const { cookie } = await signIn(s);
    const learnings = (await (
      await get(s, "/api/learnings", cookie)
    ).json()) as {
      id: number;
      project: { path: string } | null;
      groupPath: string | null;
      canEdit: boolean;
    }[];
    expect(
      learnings
        .map((l) => [l.id, l.project?.path ?? l.groupPath, l.canEdit])
        .sort(),
    ).toEqual(
      [
        [own, "acme/app", true],
        [group, "acme", false],
      ].sort(),
    );
  });

  it("links a Learning proposed from a Finding to the Finding and its Change Request", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const [finding] = await s.sql<{ id: number }[]>`
      with cr as (
        insert into change_request (project_id, iid) values (${s.projects["acme/app"] ?? 0}, 42) returning id
      ), run as (
        insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at)
        select id, 'acme/app', 'review', 'completed', now(), now() from cr returning id, change_request_id
      )
      insert into finding (change_request_id, first_run_id, severity, title, category, message, path, start_line, end_line, side)
      select change_request_id, id, 'high', 'Float money', 'bug', 'Use integer cents', 'src/pay.ts', 12, 14, 'new' from run
      returning id::int`;
    const [learning] = await s.sql<{ id: number }[]>`
      insert into learning (forge_instance_id, scope, project_id, text, state, source, author, source_finding_id)
      values (${s.forgeInstanceId}, 'project', ${s.projects["acme/app"] ?? 0}, 'Money in cents', 'pending', 'finding', 'bot', ${finding?.id ?? 0})
      returning id::int`;
    const plain = await seedLearning(s, {
      project: "acme/app",
      state: "active",
    });
    const { cookie } = await signIn(s);
    const learnings = (await (
      await get(s, "/api/learnings", cookie)
    ).json()) as {
      id: number;
      origin: unknown;
    }[];
    expect(learnings.find((l) => l.id === learning?.id)?.origin).toEqual({
      changeRequestIid: 42,
      changeRequestUrl: `${trimSlashes(s.gitlab.baseUrl)}/acme/app/-/merge_requests/42`,
      finding: {
        title: "Float money",
        severity: "high",
        path: "src/pay.ts",
        line: 12,
      },
    });
    expect(learnings.find((l) => l.id === plain)?.origin).toBeNull();
  });

  it("accepts, disables and enables a Project Learning as a Maintainer", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const id = await seedLearning(s, { project: "acme/app", state: "pending" });
    const { cookie } = await signIn(s);
    const state = async () =>
      (
        await s.sql`select state, confirmed_by from learning where id = ${id}`
      )[0];
    expect((await post(s, `/api/learnings/${id}/accept`, cookie)).status).toBe(
      200,
    );
    expect(await state()).toEqual({ state: "active", confirmed_by: "ada" });
    expect((await post(s, `/api/learnings/${id}/disable`, cookie)).status).toBe(
      200,
    );
    expect((await state())?.state).toBe("disabled");
    expect((await post(s, `/api/learnings/${id}/enable`, cookie)).status).toBe(
      200,
    );
    expect((await state())?.state).toBe("active");
    const again = await post(s, `/api/learnings/${id}/accept`, cookie);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "This Learning is active." });
  });

  it("checks the role live, so a demoted Maintainer is refused", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const id = await seedLearning(s, { project: "acme/app", state: "pending" });
    const { cookie } = await signIn(s);
    await get(s, "/api/projects", cookie);
    s.gitlab.roles.set(8, 30);
    const response = await post(s, `/api/learnings/${id}/accept`, cookie);
    expect(response.status).toBe(403);
  });

  it("hides Learnings of Projects the user cannot see", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const id = await seedLearning(s, {
      project: "other/secret",
      state: "pending",
    });
    const { cookie } = await signIn(s);
    expect((await post(s, `/api/learnings/${id}/accept`, cookie)).status).toBe(
      404,
    );
  });

  it("refuses changes from another origin", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const id = await seedLearning(s, { project: "acme/app", state: "pending" });
    const { cookie } = await signIn(s);
    const response = await post(
      s,
      `/api/learnings/${id}/accept`,
      cookie,
      "https://evil.example.com",
    );
    expect(response.status).toBe(403);
  });
});

describe("web Learning changes", () => {
  const learning = async (s: Setup, id: number) =>
    (
      await s.sql`
        select scope, project_id::int as "projectId", group_path as "groupPath",
               text, state, source, author
        from learning where id = ${id}`
    )[0];

  it("lists the groups above visible Projects with whether the user maintains them", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 30);
    s.gitlab.roles.set(9, 30);
    s.gitlab.groupRoles.set("acme", 40);
    const { cookie } = await signIn(s);
    const groups = await (await get(s, "/api/groups", cookie)).json();
    expect(groups).toEqual([{ path: "acme", canEdit: true }]);
    const id = await seedLearning(s, { group: "acme", state: "active" });
    const listed = (await (await get(s, "/api/learnings", cookie)).json()) as {
      id: number;
      canEdit: boolean;
    }[];
    expect(listed).toEqual([expect.objectContaining({ id, canEdit: true })]);
  });

  it("creates active Learnings of a maintained Project and group, and refuses the rest", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    s.gitlab.roles.set(9, 30);
    s.gitlab.groupRoles.set("acme", 30);
    const { cookie } = await signIn(s);
    const project = await send(s, "POST", "/api/learnings", cookie, {
      scope: "project",
      projectId: s.projects["acme/app"],
      text: "  Money in cents ",
    });
    expect(project.status).toBe(201);
    const { id } = (await project.json()) as { id: number };
    expect(await learning(s, id)).toEqual({
      scope: "project",
      projectId: s.projects["acme/app"],
      groupPath: null,
      text: "Money in cents",
      state: "active",
      source: "web",
      author: "ada",
    });
    const developer = await send(s, "POST", "/api/learnings", cookie, {
      scope: "project",
      projectId: s.projects["acme/infra"],
      text: "Rule",
    });
    expect(developer.status).toBe(403);
    expect(await developer.json()).toEqual({
      error: "Changing Learnings of acme/infra needs the Maintainer role.",
    });
    const group = await send(s, "POST", "/api/learnings", cookie, {
      scope: "group",
      groupPath: "acme",
      text: "Rule",
    });
    expect(group.status).toBe(403);
    s.gitlab.groupRoles.set("acme", 50);
    const owner = await send(s, "POST", "/api/learnings", cookie, {
      scope: "group",
      groupPath: "acme",
      text: "Rule",
    });
    expect(owner.status).toBe(201);
    const hidden = await send(s, "POST", "/api/learnings", cookie, {
      scope: "group",
      groupPath: "other",
      text: "Rule",
    });
    expect(hidden.status).toBe(404);
    const empty = await send(s, "POST", "/api/learnings", cookie, {
      scope: "project",
      projectId: s.projects["acme/app"],
      text: "   ",
    });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "A rule cannot be empty." });
    const nul = await send(s, "POST", "/api/learnings", cookie, {
      scope: "project",
      projectId: s.projects["acme/app"],
      text: "Rule\u0000",
    });
    expect(await nul.json()).toEqual({ error: "A rule cannot contain NUL." });
  });

  it("edits a Learning within the byte cap, but not an expired one", async () => {
    const s = await setup();
    s.host.learningCaps.maxActiveBytes = 20;
    s.gitlab.roles.set(8, 40);
    const id = await seedLearning(s, {
      project: "acme/app",
      state: "active",
      text: "Use tabs",
    });
    const { cookie } = await signIn(s);
    const edit = (text: string) =>
      send(s, "PUT", `/api/learnings/${id}`, cookie, { text });
    expect((await edit("Use two spaces")).status).toBe(200);
    expect((await learning(s, id))?.text).toBe("Use two spaces");
    const tooLong = await edit("Use two spaces, always");
    expect(tooLong.status).toBe(409);
    expect(await tooLong.json()).toEqual({
      error: "The Project reached its cap of 20 bytes of active Learnings.",
    });
    await s.sql`update learning set state = 'expired' where id = ${id}`;
    expect((await edit("Tabs")).status).toBe(409);
  });

  it("promotes an active Project Learning to a group above it, which needs both roles", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const id = await seedLearning(s, { project: "acme/app", state: "active" });
    const pending = await seedLearning(s, {
      project: "acme/app",
      state: "pending",
    });
    const { cookie } = await signIn(s);
    const promote = (learningId: number, groupPath: string) =>
      send(s, "POST", `/api/learnings/${learningId}/promote`, cookie, {
        groupPath,
      });
    expect((await promote(id, "acme")).status).toBe(403);
    s.gitlab.groupRoles.set("acme", 40);
    expect((await promote(id, "other")).status).toBe(409);
    expect((await promote(pending, "acme")).status).toBe(409);
    expect((await promote(id, "acme")).status).toBe(200);
    expect(await learning(s, id)).toEqual(
      expect.objectContaining({
        scope: "group",
        projectId: null,
        groupPath: "acme",
        state: "active",
      }),
    );
  });

  it("disables and enables a group Learning as a group Maintainer, never accepts one", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 30);
    s.gitlab.groupRoles.set("acme", 40);
    const id = await seedLearning(s, { group: "acme", state: "active" });
    const { cookie } = await signIn(s);
    expect((await post(s, `/api/learnings/${id}/disable`, cookie)).status).toBe(
      200,
    );
    expect((await learning(s, id))?.state).toBe("disabled");
    expect((await post(s, `/api/learnings/${id}/enable`, cookie)).status).toBe(
      200,
    );
    expect((await learning(s, id))?.state).toBe("active");
    expect((await post(s, `/api/learnings/${id}/accept`, cookie)).status).toBe(
      409,
    );
  });

  it("leaves a group the Bot User cannot read to admins", async () => {
    const s = await setup({ admins: ["ADA"] });
    s.gitlab.hiddenGroups.add("acme");
    const id = await seedLearning(s, { group: "acme", state: "active" });
    const { cookie } = await signIn(s);
    expect((await post(s, `/api/learnings/${id}/disable`, cookie)).status).toBe(
      200,
    );

    const t = await setup();
    t.gitlab.roles.set(8, 50);
    t.gitlab.hiddenGroups.add("acme");
    const other = await seedLearning(t, { group: "acme", state: "active" });
    const signedIn = await signIn(t);
    const refused = await post(
      t,
      `/api/learnings/${other}/disable`,
      signedIn.cookie,
    );
    expect(refused.status).toBe(403);
  });

  it("restores a reset of a maintained Project and lists its reset id", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const id = await seedLearning(s, { project: "acme/app", state: "active" });
    await s.sql`
      update learning set state = 'disabled', state_before_reset = 'active',
        reset_id = 7
      where id = ${id}`;
    const secret = await seedLearning(s, {
      project: "other/secret",
      state: "active",
    });
    await s.sql`
      update learning set state = 'disabled', state_before_reset = 'active',
        reset_id = 8
      where id = ${secret}`;
    const { cookie } = await signIn(s);
    const listed = (await (await get(s, "/api/learnings", cookie)).json()) as {
      resetId: number | null;
    }[];
    expect(listed.map((l) => l.resetId)).toEqual([7]);
    expect((await post(s, "/api/resets/8/restore", cookie)).status).toBe(404);
    const restored = await post(s, "/api/resets/7/restore", cookie);
    expect(await restored.json()).toEqual({ restored: 1, overCap: 0 });
    expect((await learning(s, id))?.state).toBe("active");
  });
});

async function seedRun(
  s: Setup,
  path: string,
  call: { cost: number | null; at: string; tokens?: number; model?: string },
) {
  const [cr] = await s.sql<{ id: string }[]>`
    insert into change_request (project_id, iid)
    values (${s.projects[path] ?? 0}, ${Math.floor(Math.random() * 1e9)}) returning id`;
  const [run] = await s.sql<{ id: string }[]>`
    insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at, created_at)
    values (${cr?.id ?? 0}, ${path}, 'review', 'completed', now(), now(), ${call.at})
    returning id`;
  await s.sql`
    insert into model_call (run_id, role, model, input_tokens, output_tokens,
      cached_tokens, cache_write_tokens, cost, created_at)
    values (${run?.id ?? 0}, 'review', ${call.model ?? "m"}, ${call.tokens ?? 100}, 0, 0, 0,
      ${call.cost}, ${call.at})`;
}

describe("web usage and budgets", () => {
  const now = new Date("2026-12-09T12:00:00Z");

  async function withRuns() {
    const s = await setup({ now });
    s.gitlab.roles.set(8, 30).set(9, 30);
    await seedRun(s, "acme/app", { cost: 2, at: "2026-12-09T08:00:00Z" });
    await seedRun(s, "acme/app", { cost: 1, at: "2026-12-01T08:00:00Z" });
    await seedRun(s, "acme/infra", { cost: 0.5, at: "2026-11-20T08:00:00Z" });
    await seedRun(s, "other/secret", { cost: 9, at: "2026-12-09T08:00:00Z" });
    await seedLearning(s, { project: "acme/app", state: "pending" });
    await seedLearning(s, { project: "other/secret", state: "pending" });
    return s;
  }

  it("sums usage over visible Projects only, the last day included", async () => {
    const s = await withRuns();
    const { cookie } = await signIn(s);
    const response = await get(
      s,
      "/api/usage?since=2026-11-01&until=2026-12-09&by=project",
      cookie,
    );
    const rows = (await response.json()) as { key: string; cost_usd: number }[];
    expect(rows.map((r) => [r.key, r.cost_usd])).toEqual([
      ["acme/app", 3],
      ["acme/infra", 0.5],
    ]);
  });

  it("counts Findings per category over visible Projects, or one of them", async () => {
    const s = await withRuns();
    const { cookie } = await signIn(s);
    const findings = async (path: string, states: string[]) => {
      const [run] = await s.sql<{ id: string; crId: string }[]>`
        select r.id, r.change_request_id as "crId" from run r
        where r.project_path = ${path} order by r.id limit 1`;
      for (const state of states)
        await s.sql`
          insert into finding (change_request_id, first_run_id, severity, category,
            message, path, start_line, end_line, side, state)
          values (${run?.crId ?? 0}, ${run?.id ?? 0}, 'high', 'bug', 'm', 'a.ts', 1, 1, 'new', ${state})`;
    };
    await findings("acme/app", ["open", "dismissed"]);
    await findings("acme/infra", ["dismissed"]);
    await findings("other/secret", ["dismissed", "dismissed"]);

    const all = await get(
      s,
      "/api/precision?since=2026-11-01&until=2026-12-09",
      cookie,
    );
    expect(await all.json()).toEqual([
      {
        category: "bug",
        findings: 3,
        open: 1,
        fixed: 0,
        dismissed: 2,
        dismissedShare: 2 / 3,
      },
    ]);
    const app = await get(
      s,
      `/api/precision?since=2026-11-01&until=2026-12-09&project=${s.projects["acme/app"]}`,
      cookie,
    );
    expect(
      ((await app.json()) as { dismissedShare: number }[])[0]?.dismissedShare,
    ).toBe(0.5);
  });

  it("sums cost per model and Purpose over visible Projects only", async () => {
    const s = await withRuns();
    await seedRun(s, "acme/app", {
      cost: null,
      at: "2026-12-08T08:00:00Z",
      model: "local",
    });
    await seedRun(s, "other/secret", {
      cost: 4,
      at: "2026-12-08T08:00:00Z",
      model: "local",
    });
    const { cookie } = await signIn(s);
    const models = async (query: string) =>
      (await (
        await get(
          s,
          `/api/models?since=2026-11-01&until=2026-12-09&${query}`,
          cookie,
        )
      ).json()) as { model?: string; purpose?: string; cost_usd: number }[];

    expect(
      (await models("by=model")).map((r) => [r.model, r.cost_usd]),
    ).toEqual([
      ["m", 3.5],
      ["local", 0],
    ]);
    expect(
      (await models("by=model_purpose")).map((r) => [r.model, r.purpose]),
    ).toEqual([
      ["m", "review"],
      ["local", "review"],
    ]);
    expect(
      (await models(`by=purpose&project=${s.projects["acme/infra"]}`)).map(
        (r) => [r.purpose, r.cost_usd],
      ),
    ).toEqual([["review", 0.5]]);
    const refused = await get(
      s,
      "/api/models?since=2026-11-01&until=2026-12-09&by=day",
      cookie,
    );
    expect(refused.status).toBe(400);
  });

  it("answers 404 for a Change Request, Run or Project the viewer cannot see, and hides raw errors from a Reporter", async () => {
    const s = await withRuns();
    s.gitlab.roles.set(8, 20).set(9, 40);
    await s.sql`update run set state = 'failed', error = 'model answered 401'`;
    const ids = async (path: string) => {
      const [row] = await s.sql<{ run: string; cr: string }[]>`
        select r.id as run, r.change_request_id as cr from run r
        where r.project_path = ${path} order by r.id limit 1`;
      return { run: row?.run, cr: row?.cr };
    };
    const { cookie } = await signIn(s);
    const app = await ids("acme/app");
    const infra = await ids("acme/infra");
    const secret = await ids("other/secret");

    for (const path of [
      `/api/change-requests/${secret.cr}`,
      `/api/runs/${secret.run}`,
      `/api/projects/${s.projects["other/secret"]}`,
      "/api/runs/999999",
    ])
      expect((await get(s, path, cookie)).status).toBe(404);
    const reporter = await get(s, `/api/runs/${app.run}`, cookie);
    expect(await reporter.json()).toMatchObject({
      state: "failed",
      error: null,
    });
    const maintainer = await get(s, `/api/runs/${infra.run}`, cookie);
    expect(await maintainer.json()).toMatchObject({
      error: "model answered 401",
    });
    const list = (await (
      await get(
        s,
        "/api/change-requests?since=2026-11-01&until=2026-12-09",
        cookie,
      )
    ).json()) as {
      total: number;
      rows: { projectPath: string; cost: number }[];
    };
    expect(list.rows.map((r) => [r.projectPath, r.cost])).toEqual([
      ["acme/app", 2],
      ["acme/app", 1],
      ["acme/infra", 0.5],
    ]);
    const project = (await (
      await get(s, `/api/projects/${s.projects["acme/app"]}`, cookie)
    ).json()) as { path: string; canEdit: boolean; runs: unknown[] };
    expect(project).toMatchObject({ path: "acme/app", canEdit: false });
    expect(project.runs).toHaveLength(2);
  });

  it("rejects a malformed usage query", async () => {
    const s = await withRuns();
    const { cookie } = await signIn(s);
    const response = await get(
      s,
      "/api/usage?since=yesterday&until=2026-12-09",
      cookie,
    );
    expect(response.status).toBe(400);
  });

  it("gives the overview of the visible Projects", async () => {
    const s = await withRuns();
    const { cookie } = await signIn(s);
    const overview = (await (await get(s, "/api/overview", cookie)).json()) as {
      month: string;
      costByDay: { day: string; costUsd: number; runs: number }[];
      monthByProject: { path: string; costUsd: number; runs: number }[];
      monthByModel: { model: string; costUsd: number; share: number | null }[];
      caps: {
        scope: string;
        name: string;
        caps: object;
        spent: { dayCost: number; monthCost: number };
      }[];
      pendingLearnings: number;
      projects: number;
    };
    expect(overview.month).toBe("2026-12");
    expect(overview.costByDay).toHaveLength(30);
    expect(overview.costByDay.at(-1)).toEqual({
      day: "2026-12-09",
      costUsd: 2,
      runs: 1,
    });
    expect(overview.costByDay[0]?.day).toBe("2026-11-10");
    expect(
      overview.costByDay.find((d) => d.day === "2026-11-20")?.costUsd,
    ).toBe(0.5);
    expect(
      overview.monthByProject.map((p) => [p.path, p.costUsd, p.runs]),
    ).toEqual([["acme/app", 3, 2]]);
    expect(overview.monthByModel).toEqual([
      expect.objectContaining({ model: "m", costUsd: 3, share: 1 }),
    ]);
    expect(overview.caps).toEqual([
      {
        scope: "project",
        name: "acme/app",
        caps: { dailyCostUsd: 50, dailyTokens: 50_000_000 },
        spent: { dayCost: 2, dayTokens: 0, monthCost: 3, monthTokens: 0 },
      },
      {
        scope: "project",
        name: "acme/infra",
        caps: { dailyCostUsd: 50, dailyTokens: 50_000_000 },
        spent: { dayCost: 0, dayTokens: 0, monthCost: 0, monthTokens: 0 },
      },
    ]);
    expect(overview.pendingLearnings).toBe(1);
    expect(overview.projects).toBe(2);
  });

  it("does not count pending Learnings past their expiry", async () => {
    const s = await withRuns();
    const { cookie } = await signIn(s);
    await s.sql`
      update learning set created_at = now() - interval '31 days'
      where state = 'pending'`;
    const overview = (await (await get(s, "/api/overview", cookie)).json()) as {
      pendingLearnings: number;
    };
    expect(overview.pendingLearnings).toBe(0);
  });
});

describe("web Change Request authors", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const range = "since=2026-11-01&until=2026-12-09";
  type Row = { projectPath: string; cost: number; author?: string | null };

  /** acme/app: renovate-bot ($2), ada ($1); acme/infra: unknown ($0.5); other/secret: renovate-bot ($9). */
  async function withAuthors(options: Parameters<typeof setup>[0] = {}) {
    const s = await setup({ now, showAuthors: true, ...options });
    await seedRun(s, "acme/app", { cost: 2, at: "2026-12-09T08:00:00Z" });
    await seedRun(s, "acme/app", { cost: 1, at: "2026-12-01T08:00:00Z" });
    await seedRun(s, "acme/infra", { cost: 0.5, at: "2026-11-20T08:00:00Z" });
    await seedRun(s, "other/secret", { cost: 9, at: "2026-12-09T08:00:00Z" });
    await s.sql`
      update change_request cr set author_username = case
        when exists (select 1 from run r join model_call mc on mc.run_id = r.id
                     where r.change_request_id = cr.id and mc.cost = 1) then 'ada'
        when cr.project_id = ${s.projects["acme/infra"] ?? 0} then null
        else 'renovate-bot' end`;
    const { cookie } = await signIn(s);
    const json = async <T>(path: string) => {
      const response = await get(s, path, cookie);
      expect(response.status).toBe(200);
      return (await response.json()) as T;
    };
    const list = (query = "") =>
      json<{ total: number; rows: Row[] }>(
        `/api/change-requests?${range}${query}`,
      );
    const spend = async (query: string) =>
      (await json<{ cost_usd: number }[]>(`/api/usage?${range}${query}`))[0]
        ?.cost_usd;
    return { ...s, cookie, json, list, spend };
  }

  it("shows and accepts no author with the setting off", async () => {
    const s = await withAuthors({ showAuthors: false });
    s.gitlab.roles.set(8, 40).set(9, 40);

    expect(await s.json("/api/me")).toMatchObject({ showAuthors: false });
    expect((await s.list()).rows.every((row) => !("author" in row))).toBe(true);
    for (const path of [
      "change-requests?",
      "usage?",
      "models?by=model&",
      "precision?",
      "runs?",
    ]) {
      const query = `/api/${path}${range}`;
      expect((await get(s, query, s.cookie)).status).toBe(200);
      expect((await get(s, `${query}&author=ada`, s.cookie)).status).toBe(400);
    }
    expect((await get(s, `/api/authors?${range}`, s.cookie)).status).toBe(404);
  });

  it("shows a Maintainer the authors and filters every number by one", async () => {
    const s = await withAuthors();
    s.gitlab.roles.set(8, 40).set(9, 40);

    expect(await s.json("/api/me")).toMatchObject({ showAuthors: true });
    expect(await s.json(`/api/authors?${range}`)).toEqual({
      authors: ["ada", "renovate-bot"],
      unknown: true,
    });
    expect(
      (await s.list("&sort=author&dir=asc")).rows.map((r) => r.author),
    ).toEqual(["ada", "renovate-bot", null]);
    const bot = await s.list("&author=Renovate-Bot");
    expect(bot.rows.map((r) => [r.projectPath, r.cost, r.author])).toEqual([
      ["acme/app", 2, "renovate-bot"],
    ]);
    expect(await s.spend("&author=renovate-bot")).toBe(2);
    expect(await s.spend("&author=(unknown)")).toBe(0.5);
    expect(
      await s.json(`/api/models?${range}&by=model&author=ada`),
    ).toMatchObject([{ model: "m", cost_usd: 1 }]);
    expect(await s.json(`/api/precision?${range}&author=ada`)).toEqual([]);
    expect(
      await s.json<{ total: number }>(`/api/runs?${range}&author=ada`),
    ).toMatchObject({ total: 1 });
  });

  it("gives a Reporter no author, and a filter covers none of their Projects", async () => {
    const s = await withAuthors();
    s.gitlab.roles.set(8, 20).set(9, 20);

    expect((await s.list()).rows.every((row) => !("author" in row))).toBe(true);
    expect(await s.json(`/api/authors?${range}`)).toEqual({
      authors: [],
      unknown: false,
    });
    expect((await s.list("&author=renovate-bot")).total).toBe(0);
    expect(await s.spend("&author=renovate-bot")).toBe(0);
    expect(
      await s.json<{ total: number }>(`/api/runs?${range}&author=renovate-bot`),
    ).toMatchObject({ total: 0 });
  });

  it("limits a mixed viewer to the Projects they maintain, and hidden authors never steer the order", async () => {
    const s = await withAuthors();
    s.gitlab.roles.set(8, 20).set(9, 40);

    const rows = (await s.list()).rows;
    expect(rows.map((r) => [r.projectPath, r.author])).toEqual([
      ["acme/app", undefined],
      ["acme/app", undefined],
      ["acme/infra", null],
    ]);
    expect(await s.spend("&author=(unknown)")).toBe(0.5);
    expect(await s.spend("&author=renovate-bot")).toBe(0);
    const order = async () =>
      (await s.list("&sort=author&dir=asc")).rows.map((r) => r.cost);
    const before = await order();
    await s.sql`
      update change_request set author_username = case author_username
        when 'ada' then 'zed' when 'renovate-bot' then 'aaron' end
      where project_id = ${s.projects["acme/app"] ?? 0}`;
    expect(await order()).toEqual(before);
  });

  it("shows an admin the authors of every Project", async () => {
    const s = await withAuthors({ admins: ["ada"] });

    expect(await s.spend("&author=renovate-bot")).toBe(11);
    expect(
      (await s.list("&author=renovate-bot")).rows.map((r) => r.projectPath),
    ).toEqual(["other/secret", "acme/app"]);
  });
});

describe("web Runs page", () => {
  /** A Change Request titled after its Project with one Run, leased when `owner` is given. */
  async function activeRun(
    s: Setup,
    projectId: number,
    state: "running" | "queued",
    owner?: string,
  ) {
    const [cr] = await s.sql<{ id: string }[]>`
      insert into change_request (project_id, iid, title, lease_owner, lease_expires_at)
      values (${projectId}, ${Math.floor(Math.random() * 1e9)}, ${`Secret plan ${projectId}`},
        ${owner ?? null}, ${owner ? s.sql`now() + interval '1 minute'` : null})
      returning id`;
    await s.sql`
      insert into run (change_request_id, project_path, kind, state, not_before,
        max_wait_at, started_at)
      values (${cr?.id ?? 0}, 'p', 'review', ${state}, now() - interval '1 minute',
        now(), ${state === "running" ? s.sql`now()` : null})`;
  }

  /** Runs in every place the queue spans: visible, hidden, disabled, another Forge. */
  async function withQueue(admins: string[] = []) {
    const s = await setup({ admins });
    s.gitlab.roles.set(8, 20).set(9, 40);
    const [elsewhere] = await s.sql<{ id: string }[]>`
      insert into forge_instance (kind, base_url)
      values ('gitlab', 'https://elsewhere.test') returning id`;
    const [credential] = await s.sql<{ id: string }[]>`
      select id from forge_credential limit 1`;
    const [foreign] = await s.sql<{ id: string }[]>`
      insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
      values (${elsewhere?.id ?? 0}, ${credential?.id ?? 0}, 8, 'elsewhere/project', false)
      returning id`;
    const [disabled] = await s.sql<{ id: string }[]>`
      insert into project (forge_instance_id, credential_id, external_id, path, register_webhook, enabled)
      values (${s.forgeInstanceId}, ${credential?.id ?? 0}, 11, 'acme/retired', false, false)
      returning id`;
    await activeRun(s, s.projects["acme/app"] ?? 0, "running", "host-a:1:x");
    await activeRun(s, s.projects["acme/infra"] ?? 0, "running", "host-b:2:y");
    await activeRun(s, s.projects["other/secret"] ?? 0, "queued");
    await activeRun(s, Number(foreign?.id), "queued");
    await activeRun(s, Number(disabled?.id), "queued");
    await activeRun(s, s.projects["acme/app"] ?? 0, "queued");
    return { s, hidden: [Number(foreign?.id), Number(disabled?.id)] };
  }

  type Queue = {
    running: { project: { path: string }; worker: string | null }[];
    runningElsewhere: number;
    waiting: { project: { path: string }; position: number | null }[];
    waitingElsewhere: number;
  };

  it("shows hidden Projects only as a count, and the worker to Maintainers only", async () => {
    const { s, hidden } = await withQueue();
    const { cookie } = await signIn(s);
    const response = await get(s, "/api/queue", cookie);
    const text = await response.text();
    const queue = JSON.parse(text) as Queue;

    expect(queue.running.map((r) => [r.project.path, r.worker])).toEqual([
      ["acme/app", null],
      ["acme/infra", "host-b"],
    ]);
    expect(queue.waiting.map((w) => [w.project.path, w.position])).toEqual([
      ["acme/app", 4],
    ]);
    expect(queue.waitingElsewhere).toBe(3);
    for (const id of [s.projects["other/secret"], ...hidden])
      expect(text).not.toContain(`Secret plan ${id}`);
    for (const path of ["other/secret", "elsewhere/project", "acme/retired"])
      expect(text).not.toContain(path);
    expect(text).not.toContain("host-a");
  });

  it("shows an admin every enabled Project on their Forge, and the rest as a count", async () => {
    const { s, hidden } = await withQueue(["ada"]);
    const { cookie } = await signIn(s);
    const text = await (await get(s, "/api/queue", cookie)).text();
    const queue = JSON.parse(text) as Queue;

    expect(queue.running.map((r) => r.worker)).toEqual(["host-a", "host-b"]);
    expect(queue.waiting.map((w) => w.project.path).sort()).toEqual([
      "acme/app",
      "other/secret",
    ]);
    expect(queue.waitingElsewhere).toBe(2);
    for (const id of hidden) expect(text).not.toContain(`Secret plan ${id}`);
    expect(text).not.toContain("elsewhere/project");
    expect(text).not.toContain("acme/retired");
  });

  it("puts the queue and the Runs that need attention on Overview", async () => {
    const { s } = await withQueue();
    await s.sql`
      update run set state = 'failed', not_before = now() - interval '2 minutes'
      where state = 'queued' and change_request_id in (
        select id from change_request where project_id = ${s.projects["acme/app"] ?? 0})`;
    const { cookie } = await signIn(s);
    const overview = (await (await get(s, "/api/overview", cookie)).json()) as {
      queue: { running: number; waiting: number };
      attention: { total: number; runs: { project: { path: string } }[] };
    };
    expect(overview.queue).toMatchObject({ running: 2, waiting: 3 });
    expect(overview.attention.total).toBe(1);
    expect(overview.attention.runs[0]?.project.path).toBe("acme/app");
  });

  it("filters finished Runs from the URL's parameters", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 20);
    await seedRun(s, "acme/app", { cost: 1, at: "2026-12-02T08:00:00Z" });
    await seedRun(s, "other/secret", { cost: 1, at: "2026-12-02T08:00:00Z" });
    await s.sql`update run set state = 'failed' where project_path = 'acme/app'`;
    const { cookie } = await signIn(s);
    const list = async (query: string) =>
      (await (
        await get(
          s,
          `/api/runs?since=2026-12-01&until=2026-12-09${query}`,
          cookie,
        )
      ).json()) as { total: number };

    expect((await list("")).total).toBe(1);
    expect((await list("&attention=true")).total).toBe(1);
    expect((await list("&state=completed")).total).toBe(0);
    expect(
      (
        await get(
          s,
          "/api/runs?since=2026-12-01&until=2026-12-09&state=queued",
          cookie,
        )
      ).status,
    ).toBe(400);
  });
});

describe("web Run acknowledgement", () => {
  async function failedRun(s: Setup, project: string) {
    const [cr] = await s.sql<{ id: string }[]>`
      insert into change_request (project_id, iid, state)
      values (${s.projects[project] ?? 0}, 1, 'opened') returning id`;
    const [run] = await s.sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, not_before, max_wait_at)
      values (${cr?.id ?? 0}, ${project}, 'review', 'failed', now(), now()) returning id`;
    return Number(run?.id);
  }
  const acknowledgement = async (s: Setup, id: number) =>
    (
      await s.sql`
        select acknowledged_by as by, acknowledged_at is not null as at
        from run where id = ${id}`
    )[0];

  it("lets a Maintainer acknowledge a Run and take it back", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const id = await failedRun(s, "acme/app");
    const { cookie } = await signIn(s);

    expect((await post(s, `/api/runs/${id}/acknowledge`, cookie)).status).toBe(
      200,
    );
    expect(await acknowledgement(s, id)).toEqual({ by: "ada", at: true });
    const undo = await s.app.request(`/api/runs/${id}/acknowledge`, {
      method: "DELETE",
      headers: { cookie, origin: publicUrl },
    });
    expect(undo.status).toBe(200);
    expect(await acknowledgement(s, id)).toEqual({ by: null, at: false });
  });

  it("checks the role live, so a demoted Maintainer is refused", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 40);
    const id = await failedRun(s, "acme/app");
    const { cookie } = await signIn(s);
    await get(s, "/api/projects", cookie);
    s.gitlab.roles.set(8, 30);

    expect((await post(s, `/api/runs/${id}/acknowledge`, cookie)).status).toBe(
      403,
    );
    s.gitlab.failing.add(8);
    s.gitlab.roles.set(8, 40);
    expect((await post(s, `/api/runs/${id}/acknowledge`, cookie)).status).toBe(
      503,
    );
    expect(await acknowledgement(s, id)).toEqual({ by: null, at: false });
  });

  it("refuses a Developer and a Run of a Project the viewer cannot see", async () => {
    const s = await setup();
    s.gitlab.roles.set(8, 30);
    const id = await failedRun(s, "acme/app");
    const hidden = await failedRun(s, "other/secret");
    const { cookie } = await signIn(s);

    expect((await post(s, `/api/runs/${id}/acknowledge`, cookie)).status).toBe(
      403,
    );
    expect(
      (await post(s, `/api/runs/${hidden}/acknowledge`, cookie)).status,
    ).toBe(404);
    expect(await acknowledgement(s, id)).toEqual({ by: null, at: false });
  });
});
