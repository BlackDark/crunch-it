import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HostConfig,
  hostConfigSchema,
  verifyWebhook,
  type WebhookKeyring,
} from "@crunch-it/core";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  forgeCredential,
  forgeGroup,
  forgeInstance,
  project,
} from "../db/schema.ts";
import { runCli } from "../test-support/cli.ts";
import { createMigratedTestDatabase } from "../test-support/database.ts";
import {
  accessLevel,
  type GitlabAdmin,
  gitlabAdmin,
  uniqueName,
} from "../test-support/gitlab/fixture.ts";
import { startWebhookReceiver } from "../test-support/gitlab/webhook-receiver.ts";
import { syncAllowList } from "./onboarding.ts";

const secretV1 = "first-master-secret-0123456789abcdef";
const secretV2 = "second-master-secret-0123456789abcdef";

let gitlab: GitlabAdmin;
let receiver: Awaited<ReturnType<typeof startWebhookReceiver>>;
let databaseUrl: string;
let sql: postgres.Sql;
let db: ReturnType<typeof drizzle>;
let group: { id: number; full_path: string };
let publicUrl: string;

beforeAll(async () => {
  gitlab = gitlabAdmin();
  receiver = await startWebhookReceiver();
});

afterAll(async () => {
  await receiver.close();
});

beforeEach(async () => {
  databaseUrl = await createMigratedTestDatabase();
  sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  db = drizzle(sql);
  group = await gitlab.createGroup(uniqueName("crunch-it-test"));
  publicUrl = `${receiver.publicUrl}/${group.full_path}`;
  return () => sql.end();
});

type Settings = {
  credentials: Record<string, string>;
  projects?: {
    project: string;
    credential: string;
    registerWebhook?: boolean;
  }[];
  groups?: {
    group: string;
    credential: string;
    includeSubgroups?: boolean;
    includeShared?: boolean;
    discoveryCredential?: string;
    registerWebhook?: boolean;
    groupWebhook?: boolean;
  }[];
  webhookSecretVersion?: number;
  webhookSecret?: string;
  webhookPreviousSecret?: string;
};

function hostSettings(settings: Settings) {
  return {
    databaseUrl,
    publicUrl,
    webhookSecret: settings.webhookSecret ?? secretV1,
    webhookSecretVersion: settings.webhookSecretVersion,
    webhookPreviousSecret: settings.webhookPreviousSecret,
    forges: [
      {
        baseUrl: gitlab.baseUrl,
        credentials: Object.fromEntries(
          Object.keys(settings.credentials).map((name) => [
            name,
            { tokenEnv: `TOKEN_${name.toUpperCase()}` },
          ]),
        ),
        projects: settings.projects ?? [],
        groups: settings.groups ?? [],
      },
    ],
  };
}

function tokenEnv(settings: Settings) {
  return Object.fromEntries(
    Object.entries(settings.credentials).map(([name, token]) => [
      `TOKEN_${name.toUpperCase()}`,
      token,
    ]),
  );
}

function workerConfig(settings: Settings): HostConfig {
  return hostConfigSchema.parse({
    command: "worker",
    ...hostSettings(settings),
  });
}

async function onboard(settings: Settings) {
  const report = await syncAllowList({
    sql,
    config: workerConfig(settings),
    env: tokenEnv(settings),
    refusedHooks: new Map(),
  });
  if (report.errors.length > 0) throw new Error(report.errors.join("\n"));
  return report;
}

async function webhookCli(args: string[], settings: Settings) {
  const dir = await mkdtemp(join(tmpdir(), "crunch-it-config-"));
  const path = join(dir, "host.yml");
  await writeFile(path, stringify(hostSettings(settings)));
  return runCli(["webhook", ...args], {
    CRUNCH_IT_CONFIG: path,
    ...tokenEnv(settings),
  });
}

async function projectRow(externalId: number) {
  const [row] = await db
    .select()
    .from(project)
    .where(eq(project.externalId, externalId));
  if (!row) throw new Error(`no project row for ${externalId}`);
  return row;
}

async function signedDeliveryVerifies(
  gitlabProjectId: number,
  hookId: number,
  keyring: WebhookKeyring,
) {
  const row = await projectRow(gitlabProjectId);
  const path = new URL(`${publicUrl}/webhooks/${row.id}`).pathname;
  await receiver.drain(path);
  await gitlab.testHook(gitlabProjectId, hookId);
  const delivery = await receiver.next(path);
  return verifyWebhook(
    keyring,
    { forgeInstanceId: row.forgeInstanceId, projectId: row.id },
    delivery,
    new Date(),
  );
}

const keyringV1: WebhookKeyring = { current: { secret: secretV1, version: 1 } };

/** The token from `crunch-it webhook token`, which also prints the URL and settings. */
const printedToken = (stdout: string) =>
  stdout.match(/^Signing token: (\S+)$/m)?.[1] ?? "";

describe("onboarding a project on GitLab CE", () => {
  it("registers a signed webhook, stores raw metadata and the Bot User, and never the signing token", async () => {
    const app = await gitlab.createProject(group.id, "app");
    await gitlab.createMergeRequest(app, {
      title: "Add a file",
      files: { "hello.txt": "hello\n" },
    });
    const bot = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.maintainer,
    );
    const settings = {
      credentials: { bot: bot.token },
      projects: [{ project: app.path, credential: "bot" }],
    };

    await onboard(settings);

    const row = await projectRow(app.id);
    expect(row).toMatchObject({
      path: app.path,
      defaultBranch: app.defaultBranch,
      registerWebhook: true,
      enabled: true,
      signingKeyVersion: 1,
    });
    const hooks = await gitlab.hooks(app.id);
    expect(hooks).toEqual([
      expect.objectContaining({
        id: row.webhookId,
        url: `${publicUrl}/webhooks/${row.id}`,
        signing_token_present: true,
      }),
    ]);
    expect(
      await signedDeliveryVerifies(app.id, hooks[0]?.id ?? 0, keyringV1),
    ).toEqual({ ok: true, value: { keyVersion: 1 } });

    const metadata = await (
      await fetch(`${gitlab.baseUrl}/api/v4/metadata`, {
        headers: { "PRIVATE-TOKEN": bot.token },
      })
    ).json();
    const [instance] = await db.select().from(forgeInstance);
    expect(instance).toMatchObject({
      kind: "gitlab",
      baseUrl: gitlab.baseUrl,
      version: metadata.version,
      metadata,
    });
    expect(await db.select().from(forgeCredential)).toEqual([
      expect.objectContaining({
        name: "bot",
        secretRef: "TOKEN_BOT",
        botUserId: bot.userId,
        botUsername: bot.username,
      }),
    ]);

    const tokenOutput = await webhookCli(["token", app.path], settings);
    expect(tokenOutput.code).toBe(0);
    const signingToken = printedToken(tokenOutput.stdout);
    const stored = JSON.stringify([
      ...(await sql`select * from forge_instance`),
      ...(await sql`select * from forge_credential`),
      ...(await sql`select * from project`),
    ]);
    expect(signingToken).toMatch(/^whsec_/);
    expect(stored).not.toContain(signingToken.slice("whsec_".length));
    expect(stored).not.toContain(bot.token);
  });

  it("checks registration again and re-registers a webhook deleted on GitLab", async () => {
    const app = await gitlab.createProject(group.id, "app");
    const bot = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.maintainer,
    );
    const settings = {
      credentials: { bot: bot.token },
      projects: [{ project: app.path, credential: "bot" }],
    };
    await onboard(settings);
    const first = await projectRow(app.id);
    await gitlab.api("DELETE", `projects/${app.id}/hooks/${first.webhookId}`);

    await onboard(settings);

    const hooks = await gitlab.hooks(app.id);
    expect(hooks).toHaveLength(1);
    expect((await projectRow(app.id)).webhookId).toBe(hooks[0]?.id);
  });

  it("with registerWebhook false and a Developer token, onboards without the webhook API and prints a token a manual hook accepts", async () => {
    const app = await gitlab.createProject(group.id, "manual");
    await gitlab.createMergeRequest(app, {
      title: "Add a file",
      files: { "a.txt": "a\n" },
    });
    const bot = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.developer,
    );
    const settings = {
      credentials: { bot: bot.token },
      projects: [
        { project: app.path, credential: "bot", registerWebhook: false },
      ],
    };

    await onboard(settings);

    const row = await projectRow(app.id);
    expect(row).toMatchObject({
      registerWebhook: false,
      webhookId: null,
      enabled: true,
    });
    expect(await gitlab.hooks(app.id)).toEqual([]);

    const printed = await webhookCli(["token", app.path], settings);
    expect(printed).toMatchObject({ code: 0, stderr: "" });
    const url = `${publicUrl}/webhooks/${row.id}`;
    expect(printed.stdout).toContain(`URL: ${url}\n`);
    const hook = await gitlab.createHook(
      app.id,
      url,
      printedToken(printed.stdout),
    );
    expect(await signedDeliveryVerifies(app.id, hook.id, keyringV1)).toEqual({
      ok: true,
      value: { keyVersion: 1 },
    });

    await onboard({ ...settings, projects: [] });

    expect(await projectRow(app.id)).toMatchObject({ enabled: false });
    expect(await gitlab.hooks(app.id)).toEqual([
      expect.objectContaining({ id: hook.id }),
    ]);
  });

  it("removing a project with a registered webhook disables it and deletes the hook", async () => {
    const app = await gitlab.createProject(group.id, "removed");
    const bot = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.maintainer,
    );
    const settings = {
      credentials: { bot: bot.token },
      projects: [{ project: app.path, credential: "bot" }],
    };
    await onboard(settings);

    await onboard({ ...settings, projects: [] });

    expect(await projectRow(app.id)).toMatchObject({
      enabled: false,
      webhookId: null,
    });
    expect(await gitlab.hooks(app.id)).toEqual([]);
  });

  it("removing the forge disables its projects, and a hook its gone token cannot delete stays and is reported", async () => {
    const app = await gitlab.createProject(group.id, "orphaned");
    const bot = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.maintainer,
    );
    await onboard({
      credentials: { bot: bot.token },
      projects: [{ project: app.path, credential: "bot" }],
    });
    const before = await projectRow(app.id);

    const report = await syncAllowList({
      sql,
      config: hostConfigSchema.parse({
        command: "worker",
        databaseUrl,
        publicUrl,
        webhookSecret: secretV1,
        forges: [
          {
            baseUrl: "https://other.example.com/",
            credentials: { other: { tokenEnv: "TOKEN_OTHER" } },
          },
        ],
      }),
      env: {},
      refusedHooks: new Map(),
    });

    expect(report.errors).toEqual([
      "https://other.example.com/: environment variable TOKEN_OTHER is not set",
      `${app.path}: webhook not deleted: environment variable TOKEN_BOT is not set`,
    ]);
    expect(await projectRow(app.id)).toMatchObject({
      enabled: false,
      webhookId: before.webhookId,
    });
    expect(await gitlab.hooks(app.id)).toEqual([
      expect.objectContaining({ id: before.webhookId }),
    ]);
  });

  it("switching to registerWebhook false forgets the registered hook, so webhook sync with a Developer token succeeds", async () => {
    const app = await gitlab.createProject(group.id, "switched");
    const maintainer = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.maintainer,
    );
    const developer = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.developer,
    );
    const credentials = { bot: maintainer.token, dev: developer.token };
    await onboard({
      credentials,
      projects: [{ project: app.path, credential: "bot" }],
    });
    const switched = {
      credentials,
      projects: [
        { project: app.path, credential: "dev", registerWebhook: false },
      ],
    };

    await onboard(switched);

    const row = await projectRow(app.id);
    expect(row).toMatchObject({
      registerWebhook: false,
      webhookId: null,
      enabled: true,
    });
    expect(await gitlab.hooks(app.id)).toEqual([
      expect.objectContaining({ url: `${publicUrl}/webhooks/${row.id}` }),
    ]);
    const synced = await webhookCli(["sync"], switched);
    expect(synced).toMatchObject({ code: 0, stderr: "" });
    expect(synced.stdout).toContain(`${app.path}: key version 1`);
  });

  it("master secret rotation keeps hooks working, and webhook sync moves them in place to the new key version", async () => {
    const app = await gitlab.createProject(group.id, "rotated");
    await gitlab.createMergeRequest(app, {
      title: "Add a file",
      files: { "b.txt": "b\n" },
    });
    const bot = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.maintainer,
    );
    const settings = {
      credentials: { bot: bot.token },
      projects: [{ project: app.path, credential: "bot" }],
    };
    await onboard(settings);
    const [hookBefore] = await gitlab.hooks(app.id);
    const rotated = {
      ...settings,
      webhookSecret: secretV2,
      webhookSecretVersion: 2,
      webhookPreviousSecret: secretV1,
    };
    const keyringV2: WebhookKeyring = {
      current: { secret: secretV2, version: 2 },
      previous: { secret: secretV1, version: 1 },
    };

    expect(
      await signedDeliveryVerifies(app.id, hookBefore?.id ?? 0, keyringV2),
    ).toEqual({ ok: true, value: { keyVersion: 1 } });

    const synced = await webhookCli(["sync"], rotated);
    expect(synced).toMatchObject({ code: 0, stderr: "" });
    expect(synced.stdout).toContain(`${app.path}: key version 2`);

    const hooksAfter = await gitlab.hooks(app.id);
    expect(hooksAfter.map((hook) => hook.id)).toEqual([hookBefore?.id]);
    expect(await projectRow(app.id)).toMatchObject({ signingKeyVersion: 2 });
    expect(
      await signedDeliveryVerifies(app.id, hookBefore?.id ?? 0, keyringV2),
    ).toEqual({ ok: true, value: { keyVersion: 2 } });
  });

  it("rotating the project token needs only the new secret", async () => {
    const app = await gitlab.createProject(group.id, "token-rotation");
    const bot = await gitlab.createProjectAccessToken(
      app.id,
      accessLevel.maintainer,
    );
    const settings = {
      credentials: { bot: bot.token },
      projects: [{ project: app.path, credential: "bot" }],
    };
    await onboard(settings);
    const before = await projectRow(app.id);

    const rotated = await gitlab.rotateProjectAccessToken(app.id, bot.id);
    await onboard({ ...settings, credentials: { bot: rotated.token } });

    expect(rotated.userId).toBe(bot.userId);
    expect(await projectRow(app.id)).toEqual(before);
    expect(await db.select().from(forgeCredential)).toEqual([
      expect.objectContaining({ botUserId: bot.userId }),
    ]);
  });

  it("a groupWebhook entry reads the group's id and registers no Project hook, even with a Maintainer token", async () => {
    const first = await gitlab.createProject(group.id, "first");
    const subgroup = await gitlab.createGroup("sub", group.id);
    const nested = await gitlab.createProject(subgroup.id, "nested");
    const bot = await gitlab.createGroupAccessToken(
      group.id,
      accessLevel.maintainer,
      ["api"],
    );

    await onboard({
      credentials: { bot: bot.token },
      groups: [
        {
          group: group.full_path,
          credential: "bot",
          includeSubgroups: true,
          groupWebhook: true,
        },
      ],
    });

    const [stored] = await db.select().from(forgeGroup);
    expect(stored?.externalId).toBe(group.id);
    expect(await gitlab.hooks(first.id)).toEqual([]);
    expect(await gitlab.hooks(nested.id)).toEqual([]);
  });

  it("a group entry skips archived projects and includes subgroups only when asked", async () => {
    const active = await gitlab.createProject(group.id, "active");
    const archived = await gitlab.createProject(group.id, "archived");
    await gitlab.archiveProject(archived.id);
    const subgroup = await gitlab.createGroup("sub", group.id);
    const nested = await gitlab.createProject(subgroup.id, "nested");
    const reader = await gitlab.createGroupAccessToken(
      group.id,
      accessLevel.reporter,
      ["read_api"],
    );
    const bot = await gitlab.createGroupAccessToken(
      group.id,
      accessLevel.developer,
      ["api"],
    );
    const entry = {
      group: group.full_path,
      credential: "bot",
      discoveryCredential: "reader",
    };
    const settings = {
      credentials: { bot: bot.token, reader: reader.token },
      groups: [{ ...entry, registerWebhook: false }],
    };

    await onboard(settings);
    const paths = async () =>
      (await db.select().from(project).where(eq(project.enabled, true)))
        .map((row) => row.path)
        .sort();
    expect(await paths()).toEqual([active.path]);

    await onboard({
      ...settings,
      groups: [{ ...entry, registerWebhook: false, includeSubgroups: true }],
    });
    expect(await paths()).toEqual([active.path, nested.path].sort());
  });

  it("a group entry leaves out Projects shared into the group and its subgroups with includeShared false", async () => {
    const subgroup = await gitlab.createGroup("sub", group.id);
    const nested = await gitlab.createProject(subgroup.id, "nested");
    const other = await gitlab.createGroup(uniqueName("crunch-it-other"));
    const shared = await gitlab.createProject(other.id, "shared");
    const sharedIntoSubgroup = await gitlab.createProject(other.id, "deeper");
    await gitlab.shareProject(shared.id, group.id, accessLevel.developer);
    await gitlab.shareProject(
      sharedIntoSubgroup.id,
      subgroup.id,
      accessLevel.developer,
    );
    const bot = await gitlab.createGroupAccessToken(
      group.id,
      accessLevel.developer,
      ["api"],
    );
    const onboardedWith = async (extra: { includeShared?: boolean }) => {
      const report = await onboard({
        credentials: { bot: bot.token },
        groups: [
          {
            group: group.full_path,
            credential: "bot",
            registerWebhook: false,
            includeSubgroups: true,
            ...extra,
          },
        ],
      });
      return report.onboarded;
    };

    expect(await onboardedWith({})).toContain(shared.path);
    expect(await onboardedWith({ includeShared: false })).toEqual([
      nested.path,
    ]);
  });
});
