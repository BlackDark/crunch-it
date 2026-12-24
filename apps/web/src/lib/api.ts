// Types only: erased at build time, so the bundle holds no server code.

import { queryOptions } from "@tanstack/solid-query";
import { hc, type InferResponseType } from "hono/client";
import type { RunStopReason } from "../../../server/src/scheduling/stop-reasons.ts";
import type { WebApi } from "../../../server/src/web/api.ts";
import type { LearningAction } from "../../../server/src/web/learnings.ts";
import type { FinishedState } from "../../../server/src/web/runs.ts";

const client = hc<WebApi>("/");
const api = client.api;

/** The session ended or never began. */
export class SignedOut extends Error {}

/** A refused request; `status` is the HTTP status. */
export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** A client error such as 403 or 404: asking again gives the same answer. */
export const isClientError = (error: unknown) =>
  error instanceof ApiError && error.status >= 400 && error.status < 500;

async function read<T>(request: Promise<Response>): Promise<T> {
  const response = await request;
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) {
    // The request validator answers with an object, which no one can read.
    const { error } = (await response.json().catch(() => ({}))) as {
      error?: unknown;
    };
    throw new ApiError(
      typeof error === "string" ? error : `${response.status}`,
      response.status,
    );
  }
  return (await response.json()) as T;
}

type Me = InferResponseType<typeof api.me.$get, 200>;
export type Overview = InferResponseType<typeof api.overview.$get, 200>;
export type Project = InferResponseType<typeof api.projects.$get, 200>[number];
export type UsageRow = InferResponseType<typeof api.usage.$get, 200>[number];
export type ChangeRequestPage = InferResponseType<
  (typeof api)["change-requests"]["$get"],
  200
>;
export type ChangeRequestRow = ChangeRequestPage["rows"][number];
type ChangeRequestDetail = InferResponseType<
  (typeof api)["change-requests"][":id"]["$get"],
  200
>;
type RunDetail = InferResponseType<(typeof api.runs)[":id"]["$get"], 200>;
export type ActiveRuns = InferResponseType<typeof api.queue.$get, 200>;
export type RunningRun = ActiveRuns["running"][number];
export type WaitingRun = ActiveRuns["waiting"][number];
type FinishedPage = InferResponseType<typeof api.runs.$get, 200>;
type ProjectDetail = InferResponseType<
  (typeof api.projects)[":id"]["$get"],
  200
>;
export type ProjectSettings = InferResponseType<
  (typeof api.projects)[":id"]["settings"]["$get"],
  200
>;
export type EffectiveSetting = ProjectSettings["settings"][number];
export type LayerSource = NonNullable<EffectiveSetting["source"]>;
type Authors = InferResponseType<typeof api.authors.$get, 200>;
export type ChangeRequestSort =
  "cost" | "total" | "runs" | "findings" | "last" | "author";
export type ChangeRequestState =
  "opened" | "merged" | "closed" | "locked" | "unknown";
export type ModelRow = InferResponseType<typeof api.models.$get, 200>[number];
type ModelBy = "model" | "purpose" | "model_purpose";
export type PrecisionRow = InferResponseType<
  typeof api.precision.$get,
  200
>[number];
export type Learning = InferResponseType<
  typeof api.learnings.$get,
  200
>[number];
type Provider = InferResponseType<typeof api.providers.$get>[number];
type Group = InferResponseType<typeof api.groups.$get, 200>[number];
export type LearningState = Learning["state"];
export type UsageBy = "project" | "group" | "day";
export type { FinishedState, LearningAction, RunStopReason };

export const meQuery = () =>
  queryOptions({
    queryKey: ["me"],
    queryFn: () => read<Me>(api.me.$get()),
    staleTime: 5 * 60_000,
  });

export const providersQuery = () =>
  queryOptions({
    queryKey: ["providers"],
    queryFn: () => read<Provider[]>(api.providers.$get()),
    staleTime: Number.POSITIVE_INFINITY,
  });

export const overviewQuery = () =>
  queryOptions({
    queryKey: ["overview"],
    queryFn: () => read<Overview>(api.overview.$get()),
  });

export const projectsQuery = () =>
  queryOptions({
    queryKey: ["projects"],
    queryFn: () => read<Project[]>(api.projects.$get()),
  });

export type UsageWindow = {
  since: string;
  until: string;
  project?: number;
  /** A Change Request author, or {@link unknownAuthor}; needs `showAuthors`. */
  author?: string;
};

/** Run states that are still queued or in flight. */
export const activeRunStates = [
  "queued",
  "retry_wait",
  "running",
  "publishing",
];

/** Sum of input, output, and cache tokens on a usage or model row. */
export const tokensOf = (row: {
  tokens_input: number;
  tokens_output: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
}) =>
  row.tokens_input +
  row.tokens_output +
  row.tokens_cache_read +
  row.tokens_cache_write;

/**
 * Cache reads over the input-side tokens (input, cache read and cache write):
 * how much of the prompt the model read from its cache. Unset when the row
 * has no input-side tokens.
 */
export const cacheReadShare = (row: {
  tokens_input: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
}) => {
  const inputSide =
    row.tokens_input + row.tokens_cache_read + row.tokens_cache_write;
  return inputSide === 0 ? undefined : row.tokens_cache_read / inputSide;
};

export const runsOf = (row: UsageRow) =>
  row.runs_review + row.runs_full_review + row.runs_reply + row.runs_cleanup;

export const findingsOf = (row: UsageRow) =>
  row.findings_open + row.findings_fixed + row.findings_dismissed;

/** The author filter's value for Change Requests with no known author. */
export const unknownAuthor = "(unknown)";

/** Query parameters are strings; an absent Project means every visible one. */
const windowParams = ({ project, author, ...rest }: UsageWindow) => ({
  ...rest,
  ...(project === undefined ? {} : { project: String(project) }),
  ...(author === undefined ? {} : { author }),
});

export const usageQuery = (query: UsageWindow & { by: UsageBy }) =>
  queryOptions({
    queryKey: ["usage", query],
    queryFn: () =>
      read<UsageRow[]>(
        api.usage.$get({ query: { ...windowParams(query), by: query.by } }),
      ),
  });

export const modelsQuery = (query: UsageWindow & { by: ModelBy }) =>
  queryOptions({
    queryKey: ["models", query],
    queryFn: () =>
      read<ModelRow[]>(
        api.models.$get({ query: { ...windowParams(query), by: query.by } }),
      ),
  });

export const changeRequestsQuery = (
  query: UsageWindow & {
    state?: ChangeRequestState;
    q?: string;
    sort: ChangeRequestSort;
    dir: "asc" | "desc";
    page: number;
    silent?: boolean;
  },
) =>
  queryOptions({
    queryKey: ["change-requests", query],
    queryFn: () =>
      read<ChangeRequestPage>(
        api["change-requests"].$get({
          query: {
            ...windowParams(query),
            ...(query.state === undefined ? {} : { state: query.state }),
            ...(query.q ? { q: query.q } : {}),
            sort: query.sort,
            dir: query.dir,
            ...(query.silent ? { silent: "true" } : {}),
            page: String(query.page),
          },
        }),
      ),
  });

export const changeRequestQuery = (id: number) =>
  queryOptions({
    queryKey: ["change-request", id],
    queryFn: () =>
      read<ChangeRequestDetail>(
        api["change-requests"][":id"].$get({ param: { id: String(id) } }),
      ),
  });

/** Refreshed every 5 seconds; Query pauses the interval while the tab is hidden. */
export const queueQuery = () =>
  queryOptions({
    queryKey: ["queue"],
    queryFn: () => read<ActiveRuns>(api.queue.$get()),
    refetchInterval: 5_000,
  });

export const finishedQuery = (
  query: UsageWindow & {
    state?: FinishedState;
    stopReason?: RunStopReason;
    attention: boolean;
    acknowledged?: boolean;
    silent?: boolean;
    page: number;
  },
) =>
  queryOptions({
    queryKey: ["runs", query],
    queryFn: () =>
      read<FinishedPage>(
        api.runs.$get({
          query: {
            ...windowParams(query),
            ...(query.state === undefined ? {} : { state: query.state }),
            ...(query.stopReason === undefined
              ? {}
              : { stopReason: query.stopReason }),
            ...(query.attention ? { attention: "true" } : {}),
            ...(query.acknowledged ? { acknowledged: "true" } : {}),
            ...(query.silent ? { silent: "true" } : {}),
            page: String(query.page),
          },
        }),
      ),
  });

/** Refreshed every 5 seconds while the Run is queued or running, like the queue. */
export const runQuery = (id: number) =>
  queryOptions({
    queryKey: ["run", id],
    queryFn: () =>
      read<RunDetail>(api.runs[":id"].$get({ param: { id: String(id) } })),
    refetchInterval: (query) =>
      activeRunStates.includes(query.state.data?.state ?? "") ? 5_000 : false,
  });

export const projectQuery = (id: number) =>
  queryOptions({
    queryKey: ["project", id],
    queryFn: () =>
      read<ProjectDetail>(
        api.projects[":id"].$get({ param: { id: String(id) } }),
      ),
  });

export const projectSettingsQuery = (id: number) =>
  queryOptions({
    queryKey: ["project", id, "settings"],
    queryFn: () =>
      read<ProjectSettings>(
        api.projects[":id"].settings.$get({ param: { id: String(id) } }),
      ),
  });

export const authorsQuery = (query: { since: string; until: string }) =>
  queryOptions({
    queryKey: ["authors", query],
    queryFn: () => read<Authors>(api.authors.$get({ query })),
  });

export const precisionQuery = (query: UsageWindow) =>
  queryOptions({
    queryKey: ["precision", query],
    queryFn: () =>
      read<PrecisionRow[]>(api.precision.$get({ query: windowParams(query) })),
  });

export const learningsQuery = () =>
  queryOptions({
    queryKey: ["learnings"],
    queryFn: () => read<Learning[]>(api.learnings.$get()),
  });

export const groupsQuery = () =>
  queryOptions({
    queryKey: ["groups"],
    queryFn: () => read<Group[]>(api.groups.$get()),
  });

export type NewLearning =
  | { scope: "project"; projectId: number; text: string }
  | { scope: "group"; groupPath: string; text: string };

export const createLearning = (learning: NewLearning) =>
  read<{ id: number }>(api.learnings.$post({ json: learning }));

export const editLearning = (id: number, text: string) =>
  read<{ ok: true }>(
    api.learnings[":id"].$put({ param: { id: String(id) }, json: { text } }),
  );

export const promoteLearning = (id: number, groupPath: string) =>
  read<{ ok: true }>(
    api.learnings[":id"].promote.$post({
      param: { id: String(id) },
      json: { groupPath },
    }),
  );

export const restoreReset = (resetId: number) =>
  read<{ restored: number; overCap: number }>(
    api.resets[":id"].restore.$post({ param: { id: String(resetId) } }),
  );

/** Marks a Run that needs attention as handled, or takes the mark back. */
export const acknowledgeRun = (id: number, acknowledged: boolean) => {
  const route = api.runs[":id"].acknowledge;
  const param = { param: { id: String(id) } };
  return read<{ ok: true }>(
    acknowledged ? route.$post(param) : route.$delete(param),
  );
};

export const changeLearning = (id: number, action: LearningAction) =>
  read<{ ok: true }>(
    api.learnings[":id"][":action"].$post({
      param: { id: String(id), action },
    }),
  );

/** Starts the Forge's OAuth flow; the browser leaves the app. */
export async function signIn(provider: string) {
  const { url } = await read<{ url: string }>(
    fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider,
        callbackURL: "/",
        errorCallbackURL: "/sign-in?failed=1",
      }),
    }),
  );
  window.location.assign(url);
}

/** Ends the session; a 401 means it had ended already. */
export async function signOut() {
  const response = await fetch("/api/auth/sign-out", { method: "POST" });
  if (!response.ok && response.status !== 401)
    throw new ApiError(`${response.status}`, response.status);
}
