import { hostConfigSchema } from "@crunch-it/core";
import { Hono } from "hono";
import postgres from "postgres";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import { syncAllowList } from "./onboarding.ts";

type FakeProject = {
  id: number;
  path_with_namespace: string;
  archived?: boolean;
};

/** The reads onboarding makes, for one group whose project list the test sets. */
async function fakeGitlab(group: { id: number; full_path: string }) {
  const state = { projects: [] as FakeProject[] };
  const app = new Hono()
    .get("/api/v4/metadata", (c) => c.json({ version: "19.6.2-ee" }))
    .get("/api/v4/user", (c) =>
      c.json({ id: 20, username: "group_30_bot_crunch_it" }),
    )
    .get("/api/v4/groups/:group", (c) =>
      decodeURIComponent(c.req.param("group")) === group.full_path
        ? c.json(group)
        : c.json({ message: "404 Group Not Found" }, 404),
    )
    .get("/api/v4/groups/:group/projects", (c) =>
      c.json(
        listed(c.req.query("with_shared"), group, state).map((p) => ({
          default_branch: "main",
          archived: false,
          ...p,
        })),
      ),
    );
  const server = Bun.serve({ fetch: app.fetch, port: 0 });
  onTestFinished(() => server.stop(true));
  return Object.assign(state, { baseUrl: `http://127.0.0.1:${server.port}` });
}

function listed(
  withShared: string | undefined,
  group: { full_path: string },
  { projects }: { projects: FakeProject[] },
) {
  return projects.filter(
    (p) =>
      withShared !== "false" ||
      p.path_with_namespace.startsWith(`${group.full_path}/`),
  );
}

async function setup() {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  onTestFinished(() => sql.end());
  const gitlab = await fakeGitlab({ id: 30, full_path: "acme" });
  const onboard = (groups: unknown[]) =>
    syncAllowList({
      sql,
      config: hostConfigSchema.parse({
        command: "worker",
        databaseUrl,
        publicUrl: "https://crunch.example.com",
        webhookSecret: "a-master-secret-of-at-least-32-chars",
        forges: [
          {
            baseUrl: gitlab.baseUrl,
            credentials: { bot: { tokenEnv: "BOT_TOKEN" } },
            groups,
          },
        ],
      }),
      env: { BOT_TOKEN: "bot-token" },
    });
  const groups = () =>
    sql<{ id: string; path: string; enabled: boolean }[]>`
      select id, path, enabled from forge_group order by id`;
  const projects = () =>
    sql<{ path: string; covered: boolean; registerWebhook: boolean }[]>`
      select path, group_id is not null as covered,
             register_webhook as "registerWebhook"
      from project where enabled order by path`;
  return { gitlab, onboard, groups, projects };
}

const entry = {
  group: "acme",
  credential: "bot",
  includeSubgroups: true,
  groupWebhook: true,
};

describe("onboarding a groupWebhook entry", () => {
  it("covers the Projects in the group's namespace and logs the group hook's URL", async () => {
    const s = await setup();
    s.gitlab.projects = [
      { id: 1, path_with_namespace: "acme/app" },
      { id: 2, path_with_namespace: "acme/sub/lib" },
    ];

    const report = await s.onboard([entry]);

    expect(report.errors).toEqual([]);
    const [group] = await s.groups();
    expect(group).toMatchObject({ path: "acme", enabled: true });
    expect(await s.projects()).toEqual([
      { path: "acme/app", covered: true, registerWebhook: false },
      { path: "acme/sub/lib", covered: true, registerWebhook: false },
    ]);
    expect(report.manualHooks).toEqual([
      {
        path: "acme",
        url: `https://crunch.example.com/webhooks/groups/${group?.id}`,
      },
    ]);
  });

  it("gives a Project shared into the group its own hook, since GitLab sends the group hook only for the group's namespace", async () => {
    const s = await setup();
    s.gitlab.projects = [
      { id: 1, path_with_namespace: "acme/app" },
      { id: 3, path_with_namespace: "other/shared" },
      { id: 4, path_with_namespace: "acme-ops/lookalike" },
    ];

    await s.onboard([{ ...entry, registerWebhook: false }]);

    expect(await s.projects()).toEqual([
      { path: "acme-ops/lookalike", covered: false, registerWebhook: false },
      { path: "acme/app", covered: true, registerWebhook: false },
      { path: "other/shared", covered: false, registerWebhook: false },
    ]);
  });

  it("leaves a shared Project out with includeShared false", async () => {
    const s = await setup();
    s.gitlab.projects = [
      { id: 1, path_with_namespace: "acme/app" },
      { id: 3, path_with_namespace: "other/shared" },
    ];

    await s.onboard([{ ...entry, includeShared: false }]);

    expect(await s.projects()).toEqual([
      { path: "acme/app", covered: true, registerWebhook: false },
    ]);
  });

  it("keeps an empty group, so its hook token stays available before the first Project", async () => {
    const s = await setup();

    const report = await s.onboard([entry]);

    expect(report.errors).toEqual([]);
    expect(await s.groups()).toEqual([
      expect.objectContaining({ path: "acme", enabled: true }),
    ]);
  });

  it("disables the group once its entry is removed", async () => {
    const s = await setup();
    s.gitlab.projects = [{ id: 1, path_with_namespace: "acme/app" }];
    await s.onboard([entry]);

    await s.onboard([]);

    expect(await s.groups()).toEqual([
      expect.objectContaining({ path: "acme", enabled: false }),
    ]);
  });
});
