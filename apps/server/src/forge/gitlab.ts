export type GitlabProject = {
  id: number;
  path_with_namespace: string;
  default_branch: string | null;
  archived: boolean;
};

export type GitlabHook = { id: number; url: string };

export type GitlabResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; status: number; retryAfterMs?: number };

export type DiffRefs = {
  base_sha: string;
  start_sha: string;
  head_sha: string;
};

export type GitlabMergeRequest = {
  iid: number;
  title: string;
  description: string | null;
  state: string;
  draft: boolean;
  labels: string[];
  author: { id: number; username: string };
  source_project_id: number;
  target_project_id: number;
  sha: string;
  source_branch: string;
  target_branch: string;
  diff_refs: DiffRefs | null;
};

export type GitlabCommit = {
  id: string;
  title: string;
  message?: string;
  parent_ids?: string[];
  created_at?: string;
};

export type GitlabDiff = {
  old_path: string;
  new_path: string;
  diff: string;
  new_file: boolean;
  deleted_file: boolean;
  /** GitLab left the diff out because the file is over its size limits. */
  collapsed?: boolean;
  too_large?: boolean;
};

export type Position = {
  position_type: "text";
  base_sha: string;
  start_sha: string;
  head_sha: string;
  old_path: string;
  new_path: string;
  old_line?: number;
  new_line?: number;
};

export type GitlabNote = {
  id: number;
  body: string;
  author: { id: number; username: string };
  system: boolean;
  resolvable: boolean;
  resolved?: boolean;
  resolved_by?: { id: number } | null;
  position?: Position | null;
};

export type GitlabDiscussion = {
  id: string;
  individual_note: boolean;
  notes: GitlabNote[];
};

export type GitlabDraftNote = { id: number; author_id: number };

export type GitlabAward = { id: number; name: string; user: { id: number } };

export type ReviewerState = "requested_changes" | "reviewed";

export type GitlabClientOptions = {
  /** Aborts every request, for example once the lease margin is lost. */
  signal?: AbortSignal;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

const defaultRequestTimeoutMs = 30_000;

export function parseRetryAfterMs(header: string | null, now = Date.now()) {
  if (!header) return undefined;
  const trimmed = header.trim();
  let ms: number;
  if (/^\d+$/.test(trimmed)) ms = Number(trimmed) * 1000;
  else {
    const date = Date.parse(trimmed);
    if (Number.isNaN(date)) return undefined;
    ms = Math.max(0, date - now);
  }
  return Number.isFinite(ms) && ms <= Number.MAX_SAFE_INTEGER
    ? Math.trunc(ms)
    : undefined;
}

export const diffTooLarge = 413;

async function boundedText(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const hookEvents = {
  merge_requests_events: true,
  note_events: true,
  push_events: false,
};

export function gitlabClient(
  baseUrl: string,
  token: string,
  options: GitlabClientOptions = {},
) {
  const send = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? defaultRequestTimeoutMs;
  const api = new URL(
    "api/v4/",
    baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`,
  );

  async function request<T>(
    method: string,
    path: string,
    body?: object,
    raw = false,
    maxBytes?: number,
  ): Promise<GitlabResult<{ data: T; nextPage: string | null }>> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    let response: Response;
    try {
      response = await send(new URL(path, api), {
        method,
        signal,
        headers: {
          "PRIVATE-TOKEN": token,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      return {
        ok: false,
        status: 0,
        error: `${method} ${path}: ${(error as Error).message}`,
      };
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const retryAfterMs = parseRetryAfterMs(
        response.headers.get("retry-after"),
      );
      return {
        ok: false,
        status: response.status,
        error: `${method} ${path}: ${response.status} ${text.slice(0, 200)}`,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
    }
    try {
      return await readBody<T>(response, `${method} ${path}`, raw, maxBytes);
    } catch (error) {
      return {
        ok: false,
        status: 0,
        error: `${method} ${path}: reading the response: ${(error as Error).message}`,
      };
    }
  }

  async function readBody<T>(
    response: Response,
    call: string,
    raw: boolean,
    maxBytes: number | undefined,
  ): Promise<GitlabResult<{ data: T; nextPage: string | null }>> {
    if (maxBytes !== undefined) {
      const text = await boundedText(response, maxBytes);
      if (text === undefined)
        return {
          ok: false,
          status: diffTooLarge,
          error: `${call}: the response exceeds ${maxBytes} bytes`,
        };
      return {
        ok: true,
        value: { data: JSON.parse(text) as T, nextPage: null },
      };
    }
    const data =
      response.status === 204
        ? undefined
        : raw
          ? await response.text()
          : ((await response.json()) as T);
    return {
      ok: true,
      value: {
        data: data as T,
        nextPage: response.headers.get("x-next-page") || null,
      },
    };
  }

  async function single<T>(method: string, path: string, body?: object) {
    const result = await request<T>(method, path, body);
    return result.ok ? { ok: true as const, value: result.value.data } : result;
  }

  async function all<T>(path: string): Promise<GitlabResult<T[]>> {
    const items: T[] = [];
    let page: string | null = "1";
    while (page) {
      const separator = path.includes("?") ? "&" : "?";
      const result: GitlabResult<{ data: T[]; nextPage: string | null }> =
        await request<T[]>(
          "GET",
          `${path}${separator}per_page=100&page=${page}`,
        );
      if (!result.ok) return result;
      items.push(...result.value.data);
      page = result.value.nextPage;
    }
    return { ok: true, value: items };
  }

  const id = encodeURIComponent;
  const mr = (projectId: number, iid: number) =>
    `projects/${projectId}/merge_requests/${iid}`;

  return {
    metadata: () => single<Record<string, unknown>>("GET", "metadata"),
    currentUser: () => single<{ id: number; username: string }>("GET", "user"),
    project: (path: string) =>
      single<GitlabProject>("GET", `projects/${id(path)}`),
    group: (path: string) =>
      single<{ id: number; full_path: string }>("GET", `groups/${id(path)}`),
    groupProjects: (
      group: string,
      include: { includeSubgroups: boolean; includeShared: boolean },
    ) =>
      all<GitlabProject>(
        `groups/${id(group)}/projects?archived=false&include_subgroups=${include.includeSubgroups}&with_shared=${include.includeShared}`,
      ),
    hook: (projectId: number, hookId: number) =>
      single<GitlabHook>("GET", `projects/${projectId}/hooks/${hookId}`),
    createHook: (projectId: number, url: string, signingToken: string) =>
      single<GitlabHook>("POST", `projects/${projectId}/hooks`, {
        url,
        signing_token: signingToken,
        ...hookEvents,
      }),
    updateHook: (
      projectId: number,
      hookId: number,
      url: string,
      signingToken: string,
    ) =>
      single<GitlabHook>("PUT", `projects/${projectId}/hooks/${hookId}`, {
        url,
        signing_token: signingToken,
        ...hookEvents,
      }),
    deleteHook: (projectId: number, hookId: number) =>
      single<undefined>("DELETE", `projects/${projectId}/hooks/${hookId}`),

    branch: (projectId: number, name: string) =>
      single<{ name: string; protected: boolean; default: boolean }>(
        "GET",
        `projects/${projectId}/repository/branches/${id(name)}`,
      ),
    /** A 404 means the file or the ref is absent. */
    fileRaw: async (
      project: number | string,
      path: string,
      ref: string,
    ): Promise<GitlabResult<string>> => {
      const read = await request<string>(
        "GET",
        `projects/${id(String(project))}/repository/files/${id(path)}/raw?ref=${id(ref)}`,
        undefined,
        true,
      );
      return read.ok ? { ok: true, value: read.value.data } : read;
    },
    mergeRequest: (projectId: number, iid: number) =>
      single<GitlabMergeRequest>("GET", mr(projectId, iid)),
    /** Adding a label the project lacks creates it. */
    changeLabels: (
      projectId: number,
      iid: number,
      labels: { add: string[]; remove: string[] },
    ) =>
      single<GitlabMergeRequest>("PUT", mr(projectId, iid), {
        add_labels: labels.add.join(","),
        remove_labels: labels.remove.join(","),
      }),
    /**
     * `straight: false` diffs from the merge base of `from` and `to`. A body
     * over `maxBytes` fails with `diffTooLarge` without being held in memory.
     */
    compare: async (
      projectId: number,
      from: string,
      to: string,
      straight: boolean,
      maxBytes: number,
    ): Promise<
      GitlabResult<{ diffs: GitlabDiff[]; commits?: GitlabCommit[] }>
    > => {
      const read = await request<{
        diffs: GitlabDiff[];
        commits?: GitlabCommit[];
      }>(
        "GET",
        `projects/${projectId}/repository/compare?from=${id(from)}&to=${id(to)}&straight=${straight}`,
        undefined,
        false,
        maxBytes,
      );
      return read.ok ? { ok: true, value: read.value.data } : read;
    },
    mergeBase: (projectId: number, refs: string[]) =>
      single<{ id: string }>(
        "GET",
        `projects/${projectId}/repository/merge_base?${refs.map((ref) => `refs[]=${id(ref)}`).join("&")}`,
      ),
    /** Includes inherited members; a 404 means the user is not a member. */
    member: (projectId: number, userId: number) =>
      single<{ id: number; access_level: number }>(
        "GET",
        `projects/${projectId}/members/all/${userId}`,
      ),
    /** Includes members inherited from parent groups; 404 when not a member. */
    groupMember: (groupPath: string, userId: number) =>
      single<{ id: number; access_level: number }>(
        "GET",
        `groups/${id(groupPath)}/members/all/${userId}`,
      ),
    discussion: (projectId: number, iid: number, discussionId: string) =>
      single<GitlabDiscussion>(
        "GET",
        `${mr(projectId, iid)}/discussions/${id(discussionId)}`,
      ),
    discussions: (projectId: number, iid: number) =>
      all<GitlabDiscussion>(`${mr(projectId, iid)}/discussions`),
    createDiscussion: (
      projectId: number,
      iid: number,
      body: string,
      position?: Position,
    ) =>
      single<GitlabDiscussion>("POST", `${mr(projectId, iid)}/discussions`, {
        body,
        position,
      }),
    replyToDiscussion: (
      projectId: number,
      iid: number,
      discussionId: string,
      body: string,
    ) =>
      single<GitlabNote>(
        "POST",
        `${mr(projectId, iid)}/discussions/${id(discussionId)}/notes`,
        { body },
      ),
    resolveDiscussion: (projectId: number, iid: number, discussionId: string) =>
      single<GitlabDiscussion>(
        "PUT",
        `${mr(projectId, iid)}/discussions/${id(discussionId)}?resolved=true`,
      ),
    notes: (projectId: number, iid: number) =>
      all<GitlabNote>(`${mr(projectId, iid)}/notes?sort=asc`),
    note: (projectId: number, iid: number, noteId: number) =>
      single<GitlabNote>("GET", `${mr(projectId, iid)}/notes/${noteId}`),
    createNote: (projectId: number, iid: number, body: string) =>
      single<GitlabNote>("POST", `${mr(projectId, iid)}/notes`, { body }),
    editNote: (projectId: number, iid: number, noteId: number, body: string) =>
      single<GitlabNote>("PUT", `${mr(projectId, iid)}/notes/${noteId}`, {
        body,
      }),
    noteAwards: (projectId: number, iid: number, noteId: number) =>
      all<GitlabAward>(`${mr(projectId, iid)}/notes/${noteId}/award_emoji`),
    awardNote: (projectId: number, iid: number, noteId: number, name: string) =>
      single<GitlabAward>(
        "POST",
        `${mr(projectId, iid)}/notes/${noteId}/award_emoji`,
        { name },
      ),
    removeNoteAward: (
      projectId: number,
      iid: number,
      noteId: number,
      awardId: number,
    ) =>
      single<undefined>(
        "DELETE",
        `${mr(projectId, iid)}/notes/${noteId}/award_emoji/${awardId}`,
      ),
    draftNotes: (projectId: number, iid: number) =>
      all<GitlabDraftNote>(`${mr(projectId, iid)}/draft_notes`),
    createDraftNote: (
      projectId: number,
      iid: number,
      note: string,
      position?: Position,
    ) =>
      single<GitlabDraftNote>("POST", `${mr(projectId, iid)}/draft_notes`, {
        note,
        position,
      }),
    deleteDraftNote: (projectId: number, iid: number, draftId: number) =>
      single<undefined>(
        "DELETE",
        `${mr(projectId, iid)}/draft_notes/${draftId}`,
      ),
    bulkPublish: (
      projectId: number,
      iid: number,
      reviewerState: ReviewerState | undefined,
    ) =>
      single<undefined>(
        "POST",
        `${mr(projectId, iid)}/draft_notes/bulk_publish`,
        reviewerState ? { reviewer_state: reviewerState } : {},
      ),
    approvedBy: async (
      projectId: number,
      iid: number,
    ): Promise<GitlabResult<number[]>> => {
      const read = await single<{ approved_by: { user: { id: number } }[] }>(
        "GET",
        `${mr(projectId, iid)}/approvals`,
      );
      return read.ok
        ? { ok: true, value: read.value.approved_by.map((a) => a.user.id) }
        : read;
    },
    /** A 409 means `sha` is no longer the head of the source branch. */
    approve: (projectId: number, iid: number, sha: string) =>
      single<unknown>("POST", `${mr(projectId, iid)}/approve`, { sha }),
    unapprove: (projectId: number, iid: number) =>
      single<unknown>("POST", `${mr(projectId, iid)}/unapprove`),
    reviewers: (projectId: number, iid: number) =>
      single<{ user: { id: number }; state: string }[]>(
        "GET",
        `${mr(projectId, iid)}/reviewers`,
      ),
  };
}

export type GitlabClient = ReturnType<typeof gitlabClient>;
