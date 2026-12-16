import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { accessLevels } from "@crunch-it/core";
import { inject } from "vitest";

export const accessLevel = accessLevels;

export function gitlabApi(baseUrl: string, token: string) {
  return async function api<T>(method: string, path: string, body?: object) {
    const response = await fetch(`${baseUrl}/api/v4/${path}`, {
      method,
      headers: {
        "PRIVATE-TOKEN": token,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  };
}

export type TestProject = { id: number; path: string; defaultBranch: string };
export type AccessToken = {
  id: number;
  token: string;
  userId: number;
  username: string;
};

export function uniqueName(prefix: string) {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

// GitLab acknowledges the commit that creates a branch before the merge request API can see the branch.
async function createWhenBranchVisible(
  author: {
    api: <T>(method: string, path: string, body?: object) => Promise<T>;
  },
  projectId: number,
  body: object,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await author.api<{ iid: number; web_url: string; sha: string }>(
        "POST",
        `projects/${projectId}/merge_requests`,
        body,
      );
    } catch (error) {
      const branchNotVisibleYet =
        error instanceof Error && error.message.includes("does not exist");
      if (!branchNotVisibleYet || attempt >= 40) throw error;
      await sleep(250);
    }
  }
}

export function gitlabAdmin() {
  const baseUrl = inject("gitlabUrl");
  const rootToken = inject("gitlabRootToken");

  const api = gitlabApi(baseUrl, rootToken);

  const expiresAt = () =>
    new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);

  async function withUsername(created: {
    id: number;
    token: string;
    user_id: number;
  }): Promise<AccessToken> {
    const user = await api<{ username: string }>(
      "GET",
      `users/${created.user_id}`,
    );
    return {
      id: created.id,
      token: created.token,
      userId: created.user_id,
      username: user.username,
    };
  }

  async function projectCount(path: string, token: string) {
    const response = await fetch(`${baseUrl}/api/v4/${path}`, {
      headers: { "PRIVATE-TOKEN": token },
    });
    if (!response.ok) return -1;
    const body = await response.json();
    return Array.isArray(body) ? body.length : 1;
  }

  // GitLab refreshes a new member's project authorizations in a background job.
  async function waitUntilVisible(path: string, token: string) {
    const expected = await projectCount(path, rootToken);
    const deadline = Date.now() + 60_000;
    while ((await projectCount(path, token)) !== expected) {
      if (Date.now() > deadline) throw new Error(`${path} stays hidden`);
      await sleep(500);
    }
  }

  return {
    baseUrl,
    api,

    async createGroup(path: string, parentId?: number) {
      return api<{ id: number; full_path: string }>("POST", "groups", {
        name: path,
        path,
        parent_id: parentId,
        visibility: "private",
      });
    },

    async createProject(
      namespaceId: number,
      path: string,
    ): Promise<TestProject> {
      const project = await api<{
        id: number;
        path_with_namespace: string;
        default_branch: string;
      }>("POST", "projects", {
        name: path,
        path,
        namespace_id: namespaceId,
        initialize_with_readme: true,
        visibility: "private",
      });
      return {
        id: project.id,
        path: project.path_with_namespace,
        defaultBranch: project.default_branch,
      };
    },

    async shareProject(projectId: number, groupId: number, level: number) {
      await api("POST", `projects/${projectId}/share`, {
        group_id: groupId,
        group_access: level,
      });
    },

    async archiveProject(projectId: number) {
      await api("POST", `projects/${projectId}/archive`);
    },

    async createProjectAccessToken(
      projectId: number,
      level: number,
      scopes: string[] = ["api"],
    ) {
      const created = await api<{ id: number; token: string; user_id: number }>(
        "POST",
        `projects/${projectId}/access_tokens`,
        {
          name: uniqueName("bot"),
          scopes,
          access_level: level,
          expires_at: expiresAt(),
        },
      );
      await waitUntilVisible(`projects/${projectId}`, created.token);
      return withUsername(created);
    },

    async rotateProjectAccessToken(projectId: number, tokenId: number) {
      const rotated = await api<{ id: number; token: string; user_id: number }>(
        "POST",
        `projects/${projectId}/access_tokens/${tokenId}/rotate`,
        { expires_at: expiresAt() },
      );
      return withUsername(rotated);
    },

    async createGroupAccessToken(
      groupId: number,
      level: number,
      scopes: string[],
    ) {
      const created = await api<{ id: number; token: string; user_id: number }>(
        "POST",
        `groups/${groupId}/access_tokens`,
        {
          name: uniqueName("group-bot"),
          scopes,
          access_level: level,
          expires_at: expiresAt(),
        },
      );
      await waitUntilVisible(
        `groups/${groupId}/projects?include_subgroups=true&per_page=100`,
        created.token,
      );
      return withUsername(created);
    },

    async hooks(projectId: number) {
      return api<
        { id: number; url: string; signing_token_present?: boolean }[]
      >("GET", `projects/${projectId}/hooks`);
    },

    async createHook(projectId: number, url: string, signingToken: string) {
      return api<{ id: number }>("POST", `projects/${projectId}/hooks`, {
        url,
        signing_token: signingToken,
        merge_requests_events: true,
        note_events: true,
        push_events: false,
      });
    },

    async testHook(projectId: number, hookId: number) {
      await api(
        "POST",
        `projects/${projectId}/hooks/${hookId}/test/merge_requests_events`,
      );
    },

    /**
     * Opens a merge request once GitLab sees its source branch, and returns
     * once GitLab has computed its diff refs, which a Run reads first.
     */
    async openMergeRequest(
      projectId: number,
      body: {
        source_branch: string;
        target_branch: string;
        title: string;
        target_project_id?: number;
        description?: string;
        labels?: string;
      },
      author: { api: typeof api } = { api },
    ) {
      const opened = await createWhenBranchVisible(author, projectId, body);
      const target = body.target_project_id ?? projectId;
      for (let attempt = 0; attempt < 120; attempt++) {
        const read = await api<{ diff_refs: object | null }>(
          "GET",
          `projects/${target}/merge_requests/${opened.iid}`,
        );
        if (read.diff_refs !== null) return opened;
        await sleep(250);
      }
      throw new Error(`merge request !${opened.iid} has no diff refs`);
    },

    async createMergeRequest(
      project: TestProject,
      change: { title: string; files: Record<string, string> },
    ) {
      const branch = uniqueName("change");
      await api("POST", `projects/${project.id}/repository/commits`, {
        branch,
        start_branch: project.defaultBranch,
        commit_message: change.title,
        actions: Object.entries(change.files).map(([path, content]) => ({
          action: "create",
          file_path: path,
          content,
        })),
      });
      return this.openMergeRequest(project.id, {
        source_branch: branch,
        target_branch: project.defaultBranch,
        title: change.title,
      });
    },
  };
}

export type GitlabAdmin = ReturnType<typeof gitlabAdmin>;
