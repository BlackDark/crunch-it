import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const gitEnv = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

export function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    env: gitEnv,
    encoding: "utf8",
  }).trim();
}

export function gitIn(
  gitDir: string,
  env: Record<string, string>,
  ...args: string[]
) {
  return execFileSync("git", args, {
    env: { ...gitEnv, ...env, GIT_DIR: gitDir },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export type TreeEntry = string | { symlink: string } | { gitlink: string };

/**
 * A bare repository served as the Forge, plus a working copy that writes to it.
 * Branches and merge request refs are pushed explicitly.
 */
export function createGitRemote(root: string) {
  const bare = join(root, "remote.git");
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  git(root, "init", "--bare", "--quiet", "--initial-branch=main", bare);
  git(bare, "config", "uploadpack.allowFilter", "true");
  git(bare, "config", "uploadpack.allowAnySHA1InWant", "true");
  git(bare, "config", "http.receivepack", "true");
  git(root, "init", "--quiet", "--initial-branch=main", work);

  return {
    bare,
    url: `file://${bare}`,
    commit(files: Record<string, TreeEntry>, message = "change") {
      git(work, "rm", "-r", "--quiet", "--cached", "--ignore-unmatch", ".");
      git(work, "clean", "-fdxq");
      for (const [path, content] of Object.entries(files)) {
        const target = join(work, path);
        mkdirSync(dirname(target), { recursive: true });
        if (typeof content === "string") writeFileSync(target, content);
        else if ("symlink" in content) symlinkSync(content.symlink, target);
      }
      git(work, "add", "--all");
      for (const [path, content] of Object.entries(files)) {
        if (typeof content === "object" && "gitlink" in content) {
          git(
            work,
            "update-index",
            "--add",
            "--cacheinfo",
            `160000,${content.gitlink},${path}`,
          );
        }
      }
      git(work, "commit", "--quiet", "--allow-empty", "-m", message);
      const sha = git(work, "rev-parse", "HEAD");
      git(work, "push", "--quiet", bare, `${sha}:refs/fixture/${sha}`);
      return sha;
    },
    startHistory() {
      git(work, "checkout", "--quiet", "--orphan", `history-${Date.now()}`);
    },
    setRef(ref: string, sha: string) {
      git(bare, "update-ref", ref, sha);
    },
    setBranch(branch: string, sha: string) {
      git(bare, "update-ref", `refs/heads/${branch}`, sha);
    },
    setMergeRequest(iid: number, sha: string) {
      git(bare, "update-ref", `refs/merge-requests/${iid}/head`, sha);
    },
  };
}

export type GitRemote = ReturnType<typeof createGitRemote>;
