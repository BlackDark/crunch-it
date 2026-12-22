import { defaultBudgets, defaultLearningCaps } from "@crunch-it/core";
import { describe, expect, it } from "vitest";
import { gitlabCapabilities } from "../forge/capabilities.ts";
import { type GitlabMergeRequest, gitlabClient } from "../forge/gitlab.ts";
import type { ForgeContext } from "../publishing/forge-context.ts";
import { settingsOf } from "./project-settings.ts";
import { type RunConfigHost, resolveRunConfig } from "./run-config.ts";

const baseUrl = "https://gitlab.test";
const projectPath = "platform/backend/api/app";

type GroupEntry = RunConfigHost["forges"][number]["groups"][number];

/** A settings Project: `null` content is one without `.crunch-it.yml`. */
type Settings = {
  content: string | null;
  defaultBranch?: string | null;
  status?: number;
};

type FakeForge = {
  settings?: Record<string, Settings>;
  projectFile?: string;
  /** The status the branch API answers with instead of the target branch. */
  branchStatus?: number;
};

/** Serves the reads a Run start makes and records each with its token. */
function fakeGitlab(forge: FakeForge) {
  const reads: { path: string; token: string | null }[] = [];
  const ids = new Map<number, string>();
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname.replace("/api/v4/", ""));
    const token = new Headers(init?.headers).get("PRIVATE-TOKEN");
    reads.push({ path, token });
    const json = (body: unknown) => Response.json(body);
    const notFound = new Response("404 Not Found", { status: 404 });
    if (path.startsWith("projects/1/repository/branches/"))
      return forge.branchStatus
        ? new Response("bad gateway", { status: forge.branchStatus })
        : json({ name: "main", protected: true, default: true });
    if (path === "projects/1/repository/files/.crunch-it.yml/raw")
      return forge.projectFile === undefined
        ? notFound
        : new Response(forge.projectFile);
    const file =
      /^projects\/(\d+)\/repository\/files\/\.crunch-it\.yml\/raw$/.exec(path);
    if (file) {
      const group = ids.get(Number(file[1])) ?? "";
      const content = forge.settings?.[group]?.content;
      return typeof content === "string" ? new Response(content) : notFound;
    }
    const settings = /^projects\/(.+)\/crunch-it-settings$/.exec(path);
    const group = settings?.[1];
    const found = group === undefined ? undefined : forge.settings?.[group];
    if (group === undefined || !found) return notFound;
    if (found.status)
      return new Response("bad gateway", { status: found.status });
    const id = 100 + ids.size;
    ids.set(id, group);
    return json({
      id,
      path_with_namespace: `${group}/crunch-it-settings`,
      default_branch:
        found.defaultBranch === undefined ? "main" : found.defaultBranch,
      archived: false,
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, reads };
}

function host(groups: GroupEntry[]): RunConfigHost {
  return {
    forges: [
      {
        kind: "gitlab",
        baseUrl,
        credentials: {
          bot: { tokenEnv: "BOT_TOKEN" },
          reader: { tokenEnv: "READ_TOKEN" },
          backend: { tokenEnv: "BACKEND_TOKEN" },
        },
        groups,
        projects: [],
      },
    ],
    allowedContextRefs: [],
    prompts: {},
    webAllowed: false,
    webTools: [],
    approvalAllowed: false,
    budgets: defaultBudgets,
    learningsAllowed: false,
    learningCaps: defaultLearningCaps,
  };
}

const entry = (group: string, extra: Partial<GroupEntry> = {}): GroupEntry => ({
  group,
  credential: "bot",
  registerWebhook: false,
  includeSubgroups: true,
  includeShared: true,
  ...extra,
});

const env = {
  BOT_TOKEN: "bot-token",
  READ_TOKEN: "read-token",
  BACKEND_TOKEN: "backend-token",
};

const mergeRequest = {
  target_branch: "main",
  source_project_id: 1,
  target_project_id: 1,
} as GitlabMergeRequest;

function harness(forge: FakeForge, groups: GroupEntry[]) {
  const gitlab = fakeGitlab(forge);
  const context: ForgeContext = {
    forge: gitlabClient(baseUrl, env.BOT_TOKEN, { fetch: gitlab.fetch }),
    projectId: 1,
    iid: 1,
    botUserId: 2,
    capabilities: gitlabCapabilities("19.6.2", {}),
    projectRowId: 1,
    baseUrl,
    token: env.BOT_TOKEN,
    botUsername: "bot",
    projectPath,
    defaultBranch: "main",
    statusCommentId: null,
  };
  const deps = {
    host: {
      ...host(groups),
      commandOverrides: ["review.minSeverity" as const],
      models: undefined,
    },
    access: { env, fetch: gitlab.fetch },
    signal: new AbortController().signal,
  };
  return { context, deps, reads: gitlab.reads };
}

const platformEntry = [entry("platform", { discoveryCredential: "reader" })];

async function resolve(forge: FakeForge, groups: GroupEntry[] = platformEntry) {
  const { context, deps, reads } = harness(forge, groups);
  const resolved = await resolveRunConfig(deps, context, mergeRequest);
  return { resolved, reads };
}

async function settings(
  forge: FakeForge,
  groups: GroupEntry[] = platformEntry,
) {
  const { context, deps } = harness(forge, groups);
  return settingsOf(deps, context);
}

const yaml = (lines: string[]) => `${lines.join("\n")}\n`;

const threeLevels = {
  platform: {
    content: yaml([
      "instructions: from-platform",
      "language: German",
      "review:",
      "  minSeverity: low",
      "  ignoreGlobs: ['platform/**']",
      "  pathInstructions: [{ path: 'a/**', instructions: platform-path }]",
      "autoReview:",
      "  ignoreAuthors: [platform-bot]",
    ]),
  },
  "platform/backend": {
    content: yaml([
      "instructions: from-backend",
      "language: French",
      "review:",
      "  ignoreGlobs: ['backend/**']",
      "autoReview:",
      "  ignoreLabels: [backend-skip]",
    ]),
  },
  "platform/backend/api": {
    content: yaml([
      "instructions: from-api",
      "review:",
      "  pathInstructions: [{ path: 'b/**', instructions: api-path }]",
    ]),
  },
};

describe("group settings across ancestor groups", () => {
  it("merges every level top to bottom: append in order, lists add, the nearest scalar wins", async () => {
    const { resolved } = await resolve({
      settings: threeLevels,
      projectFile: yaml(["instructions: from-project"]),
    });

    if (!resolved.ok) throw new Error(resolved.error);
    const { config, notices } = resolved.value;
    expect(notices).toEqual([]);
    expect(config.instructions).toBe(
      "from-platform\n\nfrom-backend\n\nfrom-api\n\nfrom-project",
    );
    expect(config.language).toBe("French");
    expect(config.review.minSeverity).toBe("low");
    expect(config.review.ignoreGlobs).toEqual(
      expect.arrayContaining(["platform/**", "backend/**", "bun.lock"]),
    );
    expect(config.review.pathInstructions).toEqual([
      { path: "a/**", instructions: "platform-path" },
      { path: "b/**", instructions: "api-path" },
    ]);
    expect(config.autoReview).toEqual({
      ignoreAuthors: ["platform-bot"],
      ignoreLabels: ["no-review", "backend-skip"],
    });
  });

  it("reads the group levels when the host config spells a group in another case", async () => {
    const { resolved } = await resolve({ settings: threeLevels }, [
      entry("Platform", { discoveryCredential: "reader" }),
    ]);

    if (!resolved.ok) throw new Error(resolved.error);
    expect(resolved.value.config.instructions).toBe(
      "from-platform\n\nfrom-backend\n\nfrom-api",
    );
  });

  it("drops a host-only key set at a middle level with a notice and keeps the rest of that level", async () => {
    const { resolved } = await resolve({
      settings: {
        ...threeLevels,
        "platform/backend": {
          content: yaml(["instructions: from-backend", "webAllowed: true"]),
        },
      },
    });

    if (!resolved.ok) throw new Error(resolved.error);
    expect(resolved.value.config.instructions).toBe(
      "from-platform\n\nfrom-backend\n\nfrom-api",
    );
    expect(resolved.value.notices).toEqual([
      expect.stringMatching(
        /platform\/backend\/crunch-it-settings.*host-only key `webAllowed`/,
      ),
    ]);
  });

  it("ignores an invalid middle file whole with a notice, and the levels above and below still apply", async () => {
    const { resolved } = await resolve({
      settings: {
        ...threeLevels,
        "platform/backend": {
          content: yaml(["review:", "  maxFindings: lots"]),
        },
      },
    });

    if (!resolved.ok) throw new Error(resolved.error);
    expect(resolved.value.config.instructions).toBe(
      "from-platform\n\nfrom-api",
    );
    expect(resolved.value.config.language).toBe("German");
    expect(resolved.value.notices).toEqual([
      expect.stringMatching(
        /platform\/backend\/crunch-it-settings is invalid.*maxFindings.*ignored/,
      ),
    ]);
    expect(resolved.value.notices[0]).not.toContain("layers below");
  });

  it("skips a group without a settings Project, an empty one and one without .crunch-it.yml", async () => {
    for (const middle of [
      undefined,
      { content: null, defaultBranch: null },
      { content: null },
    ]) {
      const settings: Record<string, Settings> = { ...threeLevels };
      if (middle) settings["platform/backend"] = middle;
      else delete settings["platform/backend"];

      const { resolved } = await resolve({ settings });

      if (!resolved.ok) throw new Error(resolved.error);
      expect(resolved.value.config.instructions).toBe(
        "from-platform\n\nfrom-api",
      );
      expect(resolved.value.notices).toEqual([]);
    }
  });

  it("fails the Run for retry on any failed read other than a 404, at every level", async () => {
    for (const group of Object.keys(threeLevels)) {
      const { resolved } = await resolve({
        settings: { ...threeLevels, [group]: { content: "", status: 502 } },
      });

      expect(resolved).toEqual({
        ok: false,
        error: expect.stringContaining(`${group}/crunch-it-settings`),
      });
    }
  });

  it("fails the Run for retry when the branch API answers 502, before reading any settings", async () => {
    const { resolved, reads } = await resolve({
      settings: threeLevels,
      branchStatus: 502,
    });

    expect(resolved).toEqual({
      ok: false,
      error: expect.stringContaining("502"),
    });
    expect(reads.map((read) => read.path)).toEqual([
      "projects/1/repository/branches/main",
    ]);
  });

  it("starts at the outermost containing entry and reads each level with the nearest entry's credential", async () => {
    const { resolved, reads } = await resolve({ settings: threeLevels }, [
      entry("platform/backend", {
        credential: "bot",
        discoveryCredential: "backend",
      }),
      entry("platform", { discoveryCredential: "reader" }),
      entry("platform-ops", { discoveryCredential: "reader" }),
    ]);

    if (!resolved.ok) throw new Error(resolved.error);
    expect(resolved.value.config.instructions).toBe(
      "from-platform\n\nfrom-backend\n\nfrom-api",
    );
    const settingsReads = reads
      .filter((r) => r.path.endsWith("crunch-it-settings"))
      .map((r) => [r.path, r.token]);
    expect(settingsReads).toEqual([
      ["projects/platform/crunch-it-settings", "read-token"],
      ["projects/platform/backend/crunch-it-settings", "backend-token"],
      ["projects/platform/backend/api/crunch-it-settings", "backend-token"],
    ]);
  });

  it("does not walk above an entry without includeSubgroups that names the Project's own group", async () => {
    const { resolved, reads } = await resolve({ settings: threeLevels }, [
      entry("platform/backend/api", { includeSubgroups: false }),
    ]);

    if (!resolved.ok) throw new Error(resolved.error);
    expect(resolved.value.config.instructions).toBe("from-api");
    expect(reads.filter((r) => r.path.endsWith("crunch-it-settings"))).toEqual([
      {
        path: "projects/platform/backend/api/crunch-it-settings",
        token: "bot-token",
      },
    ]);
  });

  it("gives a Project reached only through a projects entry no group layer", async () => {
    const { resolved, reads } = await resolve({ settings: threeLevels }, []);

    if (!resolved.ok) throw new Error(resolved.error);
    expect(resolved.value.config.instructions).toBe("");
    expect(reads.some((r) => r.path.endsWith("crunch-it-settings"))).toBe(
      false,
    );
  });

  it("hashes the merged result, so a change at any level changes the hash", async () => {
    const before = await resolve({ settings: threeLevels });
    const after = await resolve({
      settings: {
        ...threeLevels,
        platform: { content: yaml(["instructions: changed"]) },
      },
    });

    if (!before.resolved.ok || !after.resolved.ok) throw new Error("failed");
    expect(after.resolved.value.hash).not.toBe(before.resolved.value.hash);
  });
});

describe("a Project's effective settings", () => {
  const backend = { kind: "group", path: "platform/backend" } as const;

  it("equals what a Run on the default branch resolves, and names each value's layer", async () => {
    const forge = {
      settings: threeLevels,
      projectFile: yaml(["review:", "  maxFindings: 7"]),
    };
    const { resolved } = await resolve(forge);
    const read = await settings(forge);

    if (!resolved.ok || !read.ok) throw new Error("a read failed");
    const byKey = Object.fromEntries(
      read.value.settings.map((s) => [s.key, s]),
    );
    const { config } = resolved.value;
    expect(byKey.instructions?.value).toBe(config.instructions);
    expect(byKey["review.ignoreGlobs"]?.value).toEqual(
      config.review.ignoreGlobs,
    );
    expect(byKey.language).toMatchObject({ value: "French", source: backend });
    expect(byKey["review.maxFindings"]).toMatchObject({
      value: 7,
      source: { kind: "project" },
    });
    expect(byKey.instructions?.parts?.map((p) => p.source)).toEqual([
      { kind: "group", path: "platform" },
      backend,
      { kind: "group", path: "platform/backend/api" },
    ]);
    expect(read.value.files).toEqual([
      expect.objectContaining({
        source: { kind: "group", path: "platform" },
        url: `${baseUrl}/platform/crunch-it-settings`,
        found: true,
      }),
      expect.objectContaining({ found: true }),
      expect.objectContaining({ found: true }),
      {
        source: { kind: "project" },
        url: `${baseUrl}/${projectPath}/-/blob/main/.crunch-it.yml`,
        found: true,
      },
    ]);
  });

  it("shows the notice of an invalid project file and leaves the file out", async () => {
    const read = await settings({ projectFile: "review: [" });

    if (!read.ok) throw new Error(read.error);
    expect(read.value.notices).toEqual([
      expect.stringMatching(/project file is invalid/),
    ]);
    expect(
      read.value.settings.find((s) => s.key === "review.maxFindings"),
    ).toMatchObject({ value: 20, source: { kind: "default" } });
  });

  it("fails without partial settings when a group level cannot be read", async () => {
    const read = await settings({
      settings: {
        ...threeLevels,
        "platform/backend": { content: "", status: 502 },
      },
    });

    expect(read).toEqual({
      ok: false,
      error: expect.stringMatching(/502|bad gateway/),
    });
  });
});
