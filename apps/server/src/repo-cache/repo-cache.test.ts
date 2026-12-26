import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startGitHttpServer } from "../test-support/git-http-server.ts";
import {
  createGitRemote,
  type GitRemote,
  gitIn,
} from "../test-support/git-remote.ts";
import { exportTree } from "./export.ts";
import { readBlobs } from "./git.ts";
import {
  createRepoCache,
  type RepoCache,
  type RunCheckout,
} from "./repo-cache.ts";

let root: string;
let remote: GitRemote;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "repo-cache-"));
  remote = createGitRemote(root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function cache(overrides: Partial<Parameters<typeof createRepoCache>[0]> = {}) {
  return createRepoCache({
    cacheDir: join(root, "cache"),
    runDir: join(root, "runs"),
    maxAgeMs: 7 * 24 * 3600 * 1000,
    maxSizeBytes: 20 * 1024 ** 3,
    ...overrides,
  });
}

function checkout(headSha: string, extra: Partial<RunCheckout> = {}) {
  return {
    projectId: 1,
    remoteUrl: remote.url,
    targetBranch: "main",
    mergeRequestIid: 1,
    headSha,
    contextRef: { kind: "branch", name: "main" },
    ...extra,
  } satisfies RunCheckout;
}

function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`],
    )
    .sort();
}

describe("openRun", () => {
  it("exports the pinned head into repo/ without git data", async () => {
    const base = remote.commit({ "README.md": "base\n" });
    remote.setBranch("main", base);
    const head = remote.commit({
      "README.md": "head\n",
      "src/app.ts": "export {};\n",
    });
    remote.setMergeRequest(1, head);

    const opened = await cache().openRun(checkout(head, { baseSha: base }));

    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    const run = opened.value;
    expect(readdirSync(run.dir).sort()).toEqual([
      "agent",
      "context",
      "repo",
      "snapshot",
      "tmp",
    ]);
    const mode = (path: string) => lstatSync(join(run.dir, path)).mode & 0o7777;
    expect(
      ["", "repo", "context", "snapshot", "agent", "tmp"].map(mode),
    ).toEqual([0o2750, 0o2750, 0o2750, 0o2750, 0o2770, 0o2770]);
    expect(listFiles(run.repo)).toEqual(["README.md", "src/app.ts"]);
    expect(readFileSync(join(run.repo, "README.md"), "utf8")).toBe("head\n");
  });

  it.each([
    { targetBranch: "--upload-pack=x" },
    {
      contextRef: { kind: "branch", name: "refs/merge-requests/1/head" },
    } as const,
  ])("rejects %j before any git command runs", async (bad) => {
    const head = remote.commit({ "a.txt": "a" });
    remote.setRef("refs/heads/--upload-pack=x", head);

    const opened = await cache().openRun(checkout(head, bad));

    expect(opened).toMatchObject({
      ok: false,
      error: { kind: "invalid_input" },
    });
    expect(existsSync(join(root, "cache"))).toBe(false);
    expect(existsSync(join(root, "runs"))).toBe(false);
  });

  it("keeps the pinned head when the merge request moved forward", async () => {
    const pinned = remote.commit({ "a.txt": "pinned" });
    remote.setBranch("main", pinned);
    remote.setMergeRequest(1, remote.commit({ "a.txt": "newer" }));

    const opened = await cache().openRun(checkout(pinned));

    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    expect(readFileSync(join(opened.value.repo, "a.txt"), "utf8")).toBe(
      "pinned",
    );
  });

  it("fetches a last reviewed commit no ref reaches, and reports one the Forge lacks", async () => {
    const reviewed = remote.commit({ "a.txt": "reviewed" });
    remote.startHistory();
    const head = remote.commit({ "a.txt": "rewritten" });
    remote.setBranch("main", head);
    remote.setMergeRequest(1, head);

    const reachable = await cache().openRun(
      checkout(head, { lastReviewedSha: reviewed }),
    );
    const unknown = await cache().openRun(
      checkout(head, { lastReviewedSha: "e".repeat(40) }),
    );

    expect(reachable.ok).toBe(true);
    expect(unknown).toEqual({
      ok: false,
      error: { kind: "missing_commit", sha: "e".repeat(40) },
    });
  });

  it("reports a pinned head the merge request no longer contains, after fetching its ref again", async () => {
    const pinned = remote.commit({ "a.txt": "pinned" });
    remote.setBranch("main", pinned);
    remote.setMergeRequest(1, pinned);
    expect((await cache().openRun(checkout(pinned))).ok).toBe(true);
    remote.startHistory();
    remote.setMergeRequest(1, remote.commit({ "a.txt": "force-pushed" }));
    const waits: number[] = [];

    const opened = await cache({
      refWaitsMs: [10, 20],
      sleep: async (ms) => {
        waits.push(ms);
      },
    }).openRun(checkout(pinned));

    expect(opened).toEqual({
      ok: false,
      error: { kind: "head_not_in_merge_request" },
    });
    expect(waits).toEqual([10, 20]);
    expect(readdirSync(join(root, "runs"))).toHaveLength(1);
  });

  it("waits for a merge request ref that GitLab moves after the API head", async () => {
    const base = remote.commit({ "a.txt": "base" });
    remote.setBranch("main", base);
    remote.setMergeRequest(1, base);
    const pushed = remote.commit({ "a.txt": "pushed" });
    const waits: number[] = [];

    const opened = await cache({
      refWaitsMs: [10, 20, 40],
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length === 2) remote.setMergeRequest(1, pushed);
      },
    }).openRun(checkout(pushed));

    expect(opened.ok).toBe(true);
    expect(waits).toEqual([10, 20]);
  });
});

describe("the shared clone", () => {
  it("serves two concurrent Runs of one project from one clone", async () => {
    const first = remote.commit({ "a.txt": "first" });
    remote.setBranch("main", first);
    remote.setMergeRequest(1, first);
    const second = remote.commit({ "a.txt": "second" });
    remote.setMergeRequest(2, second);
    const repoCache = cache();

    const [one, two] = await Promise.all([
      repoCache.openRun(checkout(first)),
      repoCache.openRun(checkout(second, { mergeRequestIid: 2 })),
    ]);

    if (!one?.ok || !two?.ok) throw new Error("a Run failed to open");
    expect(one.value.dir).not.toBe(two.value.dir);
    expect(readFileSync(join(one.value.repo, "a.txt"), "utf8")).toBe("first");
    expect(readFileSync(join(two.value.repo, "a.txt"), "utf8")).toBe("second");
    expect(readdirSync(join(root, "cache"))).toEqual(["project-1.git"]);
  });

  it("holds every blob the diffs need, and no others", async () => {
    remote.commit({ "unrelated.txt": "never needed" });
    const base = remote.commit({ "a.txt": "base", "gone.txt": "deleted" });
    remote.setBranch("main", base);
    const reviewed = remote.commit({
      "a.txt": "reviewed",
      "gone.txt": "deleted",
    });
    const head = remote.commit({ "a.txt": "head" });
    remote.setMergeRequest(1, head);

    const opened = await cache().openRun(
      checkout(head, { baseSha: base, lastReviewedSha: reviewed }),
    );

    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    const clone = join(root, "cache", "project-1.git");
    const offline = { GIT_NO_LAZY_FETCH: "1" };
    expect(gitIn(clone, offline, "diff", base, head)).toContain("-base");
    expect(gitIn(clone, offline, "diff", reviewed, head)).toContain(
      "-reviewed",
    );
    expect(() =>
      gitIn(clone, offline, "show", `${base}~1:unrelated.txt`),
    ).toThrow();
  });

  it("gives the diff of one file from the merge request base, shaped like GitLab's", async () => {
    const base = remote.commit({ "a.txt": "one\n", "b.txt": "b\n" });
    remote.setBranch("main", base);
    const head = remote.commit({ "a.txt": "two\n", "b.txt": "c\n" });
    remote.setMergeRequest(1, head);

    const opened = await cache().openRun(checkout(head, { baseSha: base }));

    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    expect(await opened.value.patch(["a.txt"])).toEqual({
      ok: true,
      value: "@@ -1 +1 @@\n-one\n+two\n",
    });
    expect(await opened.value.patch(["*.txt"])).toEqual({
      ok: true,
      value: "",
    });
    expect(await opened.value.patch(["a.txt", "b.txt"])).toEqual({
      ok: true,
      value: "@@ -1 +1 @@\n-one\n+two\n@@ -1 +1 @@\n-b\n+c\n",
    });
  });

  it("rebuilds a deleted cache on the next Run", async () => {
    const head = remote.commit({ "a.txt": "a" });
    remote.setBranch("main", head);
    remote.setMergeRequest(1, head);
    const repoCache = cache();
    const before = await repoCache.openRun(checkout(head));
    if (!before.ok) throw new Error(JSON.stringify(before.error));
    await before.value.release();

    rmSync(join(root, "cache"), { recursive: true, force: true });
    const after = await repoCache.openRun(checkout(head));

    if (!after.ok) throw new Error(JSON.stringify(after.error));
    expect(readFileSync(join(after.value.repo, "a.txt"), "utf8")).toBe("a");
  });

  it("removes the Run directory when the Run is released", async () => {
    const head = remote.commit({ "a.txt": "a" });
    remote.setBranch("main", head);
    remote.setMergeRequest(1, head);
    const opened = await cache().openRun(checkout(head));
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));

    await opened.value.release();

    expect(existsSync(opened.value.dir)).toBe(false);
  });
});

describe("a Run directory that cannot be filled", () => {
  // A file name longer than the file system allows: git stores it, writing it fails.
  function unwritableHead() {
    const base = remote.commit({ "a.txt": "a\n" });
    remote.setBranch("main", base);
    const run = (...args: string[]) =>
      gitIn(
        remote.bare,
        { GIT_INDEX_FILE: join(root, "index") },
        ...args,
      ).trim();
    const blob = run("rev-parse", `${base}:a.txt`);
    run(
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${blob},${"x".repeat(300)}`,
    );
    const head = run("commit-tree", run("write-tree"), "-m", "long name");
    remote.setMergeRequest(1, head);
    return head;
  }

  it("fails the Run and leaves no directory behind", async () => {
    const opened = await cache().openRun(checkout(unwritableHead()));

    expect(opened).toMatchObject({ ok: false, error: { kind: "failed" } });
    expect(readdirSync(join(root, "runs"))).toEqual([]);
  });
});

describe("readBlobs", () => {
  it("rejects when a blob cannot be stored, without an unhandled pipe error", async () => {
    const head = remote.commit({ "a.txt": "a\n" });
    const oid = gitIn(remote.bare, {}, "rev-parse", `${head}:a.txt`).trim();
    // More requests than the pipe holds, so git exits with input still unread.
    const oids = Array.from({ length: 50_000 }, () => oid);

    await expect(
      readBlobs(remote.bare, oids, async () => {
        throw new Error("no space left on device");
      }),
    ).rejects.toThrow("no space left on device");
  });
});

describe("Forge credentials", () => {
  it("reach the Forge only as a header, never in argv or the clone", async () => {
    const token = `glpat-${randomBytes(12).toString("hex")}`;
    const authorization = `Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}`;
    const base = remote.commit({ "a.txt": "base" });
    remote.setBranch("main", base);
    const head = remote.commit({ "a.txt": "head", "b.txt": "b" });
    remote.setMergeRequest(1, head);
    const server = await startGitHttpServer(remote.bare, authorization);

    try {
      const opened = await cache().openRun(
        checkout(head, {
          remoteUrl: server.url,
          baseSha: base,
          auth: { origin: server.origin, authorization },
        }),
      );

      if (!opened.ok) throw new Error(JSON.stringify(opened.error));
      expect(readFileSync(join(opened.value.repo, "b.txt"), "utf8")).toBe("b");
      const posts = server.requests.filter((r) =>
        r.url.endsWith("git-upload-pack"),
      );
      expect(posts.length).toBeGreaterThanOrEqual(2);
      for (const request of server.requests) {
        expect(request.authorization).toBe(authorization);
        expect(request.processList).not.toContain(token);
        expect(request.processList).not.toContain(authorization.slice(6));
      }
      const clone = join(root, "cache", "project-1.git");
      const stored = listFiles(clone)
        .map((path) => readFileSync(join(clone, path), "latin1"))
        .filter(
          (content) =>
            content.includes(token) || content.includes(authorization.slice(6)),
        );
      expect(stored).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("are refused by the Forge without the header", async () => {
    const head = remote.commit({ "a.txt": "a" });
    remote.setBranch("main", head);
    remote.setMergeRequest(1, head);
    const server = await startGitHttpServer(remote.bare, "Basic expected");

    try {
      const opened = await cache().openRun(
        checkout(head, { remoteUrl: server.url }),
      );

      expect(opened).toMatchObject({ ok: false, error: { kind: "failed" } });
    } finally {
      await server.close();
    }
  });
});

describe("sweep", () => {
  const day = 24 * 3600 * 1000;

  async function openProject(repoCache: RepoCache, projectId: number) {
    const head = remote.commit({ "a.txt": `project ${projectId}` });
    remote.setBranch("main", head);
    remote.setMergeRequest(1, head);
    const opened = await repoCache.openRun(checkout(head, { projectId }));
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    return { ...opened.value, headSha: head };
  }

  function age(projectId: number, days: number) {
    const then = new Date(Date.now() - days * day);
    utimesSync(join(root, "cache", `project-${projectId}.git`), then, then);
  }

  function sizeOf(path: string): number {
    const stat = lstatSync(path);
    return stat.isDirectory()
      ? readdirSync(path).reduce(
          (sum, name) => sum + sizeOf(join(path, name)),
          0,
        )
      : stat.size;
  }

  const clones = () => readdirSync(join(root, "cache")).sort();

  it("removes clones unused for longer than the age limit, except one in use", async () => {
    const repoCache = cache({ maxAgeMs: 7 * day });
    await (await openProject(repoCache, 1)).release();
    await openProject(repoCache, 2);
    await (await openProject(repoCache, 3)).release();
    age(1, 8);
    age(2, 8);
    age(3, 6);

    await repoCache.sweep();

    expect(clones()).toEqual(["project-2.git", "project-3.git"]);
  });

  it("removes the least recently used clones above the size limit, except one in use", async () => {
    const big = cache();
    const first = await openProject(big, 1);
    await first.release();
    await (await openProject(big, 2)).release();
    await (await openProject(big, 3)).release();
    const limit =
      sizeOf(join(root, "cache", "project-1.git")) +
      sizeOf(join(root, "cache", "project-3.git"));
    const repoCache = cache({ maxSizeBytes: limit });
    remote.setBranch("main", first.headSha);
    remote.setMergeRequest(1, first.headSha);
    const reopened = await repoCache.openRun(checkout(first.headSha));
    expect(reopened.ok).toBe(true);
    age(1, 3);
    age(2, 2);
    age(3, 1);

    await repoCache.sweep();

    expect(clones()).toEqual(["project-1.git", "project-3.git"]);
  });

  it("keeps the directory of a Run that starts while it sweeps", async () => {
    const head = remote.commit({ "a.txt": "a\n" });
    remote.setBranch("main", head);
    remote.setMergeRequest(1, head);
    const repoCache = cache();
    let starting = true;
    const sweeping = (async () => {
      while (starting) await repoCache.sweep();
    })();

    const opened = [];
    for (let i = 0; i < 10; i++)
      opened.push(await repoCache.openRun(checkout(head)));
    starting = false;
    await sweeping;

    for (const run of opened) {
      if (!run.ok) throw new Error(JSON.stringify(run.error));
      expect(listFiles(run.value.repo)).toEqual(["a.txt"]);
    }
  });

  it("removes Run directories no live Run owns", async () => {
    const crashed = cache();
    const leftover = await openProject(crashed, 1);
    const restarted = cache();
    const live = await openProject(restarted, 1);

    await restarted.sweep();

    expect(existsSync(leftover.dir)).toBe(false);
    expect(existsSync(live.repo)).toBe(true);
  });
});

describe("a hostile repository", () => {
  it("runs no hook, filter or submodule, hides nothing and drops escaping symlinks", async () => {
    const marker = join(root, "pwned");
    const hooks = join(root, "hooks");
    mkdirSync(hooks);
    for (const hook of [
      "reference-transaction",
      "post-checkout",
      "post-merge",
    ]) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\ntouch ${marker}\n`, {
        mode: 0o755,
      });
    }
    const globalConfig = join(root, "hostile.gitconfig");
    writeFileSync(
      globalConfig,
      [
        "[core]",
        `  hooksPath = ${hooks}`,
        '[filter "lfs"]',
        `  smudge = sh -c 'touch ${marker}; cat'`,
        "  required = true",
        '[filter "evil"]',
        `  smudge = sh -c 'touch ${marker}; cat'`,
        '[protocol "ext"]',
        "  allow = always",
        "",
      ].join("\n"),
    );
    vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
    vi.stubEnv("HOME", root);

    const lfsPointer =
      "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 3\n";
    const head = remote.commit({
      ".gitattributes":
        "*.bin filter=lfs diff=lfs merge=lfs -text\n*.txt filter=evil ident\nhidden.md export-ignore\n",
      ".gitmodules": `[submodule "sub"]\n  path = vendor/sub\n  url = ext::sh -c touch% ${marker}\n`,
      ".githooks/post-checkout": `#!/bin/sh\ntouch ${marker}\n`,
      "vendor/sub": { gitlink: "1".repeat(40) },
      "model.bin": lfsPointer,
      "notes.txt": "$Id$\n",
      "hidden.md": "still here\n",
      "inside-link": { symlink: "notes.txt" },
      "dir/up-link": { symlink: "../notes.txt" },
      "etc-link": { symlink: "/etc/passwd" },
      "escape-link": { symlink: "../../../outside" },
      self: { symlink: "." },
      sneaky: { symlink: "self/../outside" },
      "AGENTS.md": "context rules\n",
      ".agents/skills/review/SKILL.md": "skill\n",
      ".agents/skills/leak/SKILL.md": { symlink: "/etc/passwd" },
      ".agents/skills/local-link.md": { symlink: "review/SKILL.md" },
    });
    remote.setBranch("main", head);
    remote.setMergeRequest(1, head);

    const opened = await cache().openRun(checkout(head));

    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    const run = opened.value;
    expect(existsSync(marker)).toBe(false);
    expect(listFiles(run.repo)).toEqual([
      ".agents/skills/local-link.md",
      ".agents/skills/review/SKILL.md",
      ".gitattributes",
      ".githooks/post-checkout",
      ".gitmodules",
      "AGENTS.md",
      "dir/up-link",
      "hidden.md",
      "inside-link",
      "model.bin",
      "notes.txt",
      "self",
    ]);
    expect(readFileSync(join(run.repo, "model.bin"), "utf8")).toBe(lfsPointer);
    expect(readFileSync(join(run.repo, "notes.txt"), "utf8")).toBe("$Id$\n");
    expect(readFileSync(join(run.repo, "dir/up-link"), "utf8")).toBe("$Id$\n");
    expect(existsSync(join(run.repo, "vendor"))).toBe(false);
    expect(listFiles(run.context)).toEqual([
      "AGENTS.md",
      "skills/review/SKILL.md",
    ]);
  });

  it("refuses chained symlinks that traverse outside the export root", async () => {
    const upFile = join(root, "up-blob");
    const targetFile = join(root, "target-blob");
    writeFileSync(upFile, "..");
    writeFileSync(targetFile, "x");
    const up = gitIn(remote.bare, {}, "hash-object", "-w", upFile).trim();
    const target = gitIn(
      remote.bare,
      {},
      "hash-object",
      "-w",
      targetFile,
    ).trim();
    const parent = join(root, "chained");
    const repo = join(parent, "repo");
    mkdirSync(repo, { recursive: true });

    const exported = await exportTree(
      remote.bare,
      [
        { mode: "120000", oid: up, path: "a/b" },
        { mode: "120000", oid: up, path: "a/b/c" },
        { mode: "120000", oid: target, path: "a/b/c/tmp/pwn" },
      ],
      repo,
      { destination: (entry) => entry.path, symlinks: true },
    );

    expect(exported).toEqual({ ok: true, value: undefined });
    expect(existsSync(join(parent, "tmp"))).toBe(false);
    expect(existsSync(join(repo, "tmp"))).toBe(false);
  });
});
