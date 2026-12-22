/**
 * The web app on a seeded database, for trying it out and for screenshots:
 * `mise run web:demo`. A fake GitLab signs everyone in as @ada at once.
 * Development only; nothing here runs in a deployment.
 */
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import postgres from "postgres";
import { migrateDatabase } from "../../db/migrate.ts";
import { webApi } from "../../web/api.ts";
import { webAuth } from "../../web/auth.ts";
import { webStatic } from "../../web/static.ts";
import { seedDemo } from "./seed.ts";

const port = Number(process.env.CRUNCH_IT_DEMO_PORT ?? 8090);
const gitlabPort = port + 1;
/** The origin the browser uses: the Vite dev server's when it proxies the API. */
const publicUrl =
  process.env.CRUNCH_IT_DEMO_PUBLIC_URL ?? `http://localhost:${port}`;
const gitlabUrl = `http://localhost:${gitlabPort}`;
const adminUrl =
  process.env.TEST_DATABASE_URL ??
  "postgres://crunch:crunch@127.0.0.1:55432/crunch";
const webDir = fileURLToPath(new URL("../../../../web/dist", import.meta.url));

/** Access levels of @ada (user 77) per Project path; absent: not a member. */
export const demoRoles: Record<string, number> = {
  "acme/platform/api-gateway": 40,
  "acme/platform/auth-service": 40,
  "acme/platform/billing": 40,
  "acme/web/storefront": 40,
  "acme/web/design-system": 30,
  "acme/mobile/ios-app": 40,
  "acme/data/pipeline": 40,
  "tools/infra-modules": 20,
};

/** Access levels of @ada per group path, inherited ones included. */
const demoGroupRoles: Record<string, number> = {
  "acme/platform": 40,
  "acme/web": 40,
  "acme/data": 40,
};

/** Settings files the Project settings card reads, by GitLab project id. */
const demoSettingsProjects: Record<string, number> = {
  "acme/crunch-it-settings": 900,
  "acme/platform/crunch-it-settings": 901,
};
const demoSettingsFiles: Record<number, string> = {
  900: "instructions: Follow the Acme security checklist.\nreview:\n  ignoreGlobs: ['**/*.lock']\nautoReview:\n  ignoreAuthors: [renovate-bot]\n",
  901: "review:\n  minSeverity: high\nweb:\n  enabled: true\n",
  // acme/platform/api-gateway
  100: "instructions: Check every route for an auth guard.\nreview:\n  pathInstructions:\n    - path: 'migrations/**'\n      instructions: Migrations must be reversible.\n  maxFindings: 0\n",
};

function fakeGitlab(externalRoles: Map<number, number>) {
  return new Hono()
    .get("/api/v4/projects/:id/repository/files/:file/raw", (c) => {
      const file = demoSettingsFiles[Number(c.req.param("id"))];
      return file === undefined
        ? c.json({ message: "404 File Not Found" }, 404)
        : c.text(file);
    })
    .get("/api/v4/projects/:id", (c) => {
      const id = demoSettingsProjects[decodeURIComponent(c.req.param("id"))];
      return id === undefined
        ? c.json({ message: "404 Project Not Found" }, 404)
        : c.json({ id, default_branch: "main" });
    })
    .get("/oauth/authorize", (c) => {
      const back = new URL(c.req.query("redirect_uri") ?? publicUrl);
      back.searchParams.set("code", "demo");
      back.searchParams.set("state", c.req.query("state") ?? "");
      return c.redirect(back.toString());
    })
    .post("/oauth/token", (c) =>
      c.json({ access_token: "demo", token_type: "Bearer", expires_in: 7200 }),
    )
    .get("/api/v4/user", (c) =>
      c.json({
        id: 77,
        username: "ada",
        name: "Ada Lovelace",
        avatar_url: null,
      }),
    )
    .get("/api/v4/projects/:id/members/all/:user", (c) => {
      const level = externalRoles.get(Number(c.req.param("id")));
      return level === undefined
        ? c.json({ message: "404 Not found" }, 404)
        : c.json({ id: 77, username: "ada", access_level: level });
    })
    .get("/api/v4/groups/:group/members/all/:user", (c) => {
      const level = demoGroupRoles[decodeURIComponent(c.req.param("group"))];
      return level === undefined
        ? c.json({ message: "404 Not found" }, 404)
        : c.json({ id: 77, username: "ada", access_level: level });
    });
}

async function main() {
  const name = "crunch_web_demo";
  // One demo per server at a time. The lock lives in the `postgres` database,
  // whatever database TEST_DATABASE_URL names, and as long as this connection,
  // which never recycles; losing it ends the demo rather than the lock.
  const lockUrl = new URL(adminUrl);
  lockUrl.pathname = "/postgres";
  let holding = false;
  const admin = postgres(lockUrl.toString(), {
    max: 1,
    idle_timeout: 0,
    max_lifetime: null,
    onnotice: () => {},
    onclose: () => {
      if (!holding) return;
      console.error(`lost the ${name} lock; stopping the demo`);
      process.exit(1);
    },
  });
  const [lock] = await admin<{ held: boolean }[]>`
    select pg_try_advisory_lock(hashtext(${name})) as held`;
  if (!lock?.held) {
    await admin.end();
    throw new Error(`${name} is in use: another web demo runs; stop it first`);
  }
  holding = true;
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.unsafe(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const migrated = await migrateDatabase(url.toString());
  if (!migrated.ok) throw new Error(migrated.error);
  const sql = postgres(url.toString(), { max: 4, onnotice: () => {} });
  const authSql = postgres(url.toString(), { max: 2, onnotice: () => {} });
  const projects = await seedDemo(sql, gitlabUrl, new Date());
  // Live leases heartbeat as a worker's would, so running Runs stay running;
  // the lease seeded as already expired stays lost.
  setInterval(() => {
    // A postgres.js query runs only once it is awaited or caught.
    sql`
      update change_request
      set lease_expires_at = now() + interval '45 seconds', lease_heartbeat_at = now()
      where lease_expires_at > now()`.catch(() => {});
  }, 15_000).unref();
  const roles = new Map<number, number>();
  for (const [path, externalId] of projects)
    if (demoRoles[path] !== undefined) roles.set(externalId, demoRoles[path]);

  const host = {
    publicUrl,
    authSecret: "demo-secret-demo-secret-demo-secret",
    forges: [
      {
        kind: "gitlab" as const,
        baseUrl: gitlabUrl,
        credentials: { bot: { tokenEnv: "BOT_TOKEN" } },
        groups: [
          {
            group: "acme",
            includeSubgroups: true,
            includeShared: true,
            registerWebhook: false,
            credential: "bot",
            budgets: {
              dailyCostUsd: 60,
              monthlyCostUsd: 900,
              subgroups: [{ group: "acme/platform", dailyCostUsd: 20 }],
            },
          },
        ],
        projects: [
          {
            project: "acme/web/storefront",
            credential: "bot",
            registerWebhook: false,
            budgets: { dailyCostUsd: 8 },
          },
        ],
        oauth: {
          clientId: "demo",
          clientSecretEnv: "OAUTH_SECRET",
          admins: [],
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
      rawDiffMaxBytes: 50 * 1024 * 1024,
      dailyCostUsd: 15,
      dailyTokens: 50_000_000,
      hourlyRuns: 20,
      hourlyCostUsd: 20,
    },
    learningCaps: { maxActive: 50, maxActiveBytes: 8192, maxPending: 20 },
    allowedContextRefs: [],
    prompts: {},
    webAllowed: false,
    webTools: [],
    approvalAllowed: false,
    learningsAllowed: true,
    commandOverrides: ["review.minSeverity" as const],
    showAuthors: true,
  };
  const env = { BOT_TOKEN: "bot", OAUTH_SECRET: "demo" };
  const app = new Hono();
  app.route(
    "/",
    webApi({
      sql,
      auth: webAuth({ sql: authSql, host, env }),
      host,
      forge: { env },
    }),
  );
  app.route("/", webStatic(webDir));
  Bun.serve({ fetch: fakeGitlab(roles).fetch, port: gitlabPort });
  Bun.serve({ fetch: app.fetch, port });
  console.log(
    `crunch-it web demo on http://localhost:${port}, for the browser at ${publicUrl} (fake GitLab on ${gitlabUrl})`,
  );
}

await main();
