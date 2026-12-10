import { z } from "zod";

const change = <T extends z.ZodType>(value: T) =>
  z.object({ previous: value.nullish(), current: value.nullish() }).optional();

const mergeRequestPayload = z.object({
  object_kind: z.literal("merge_request"),
  user: z.object({ id: z.number(), username: z.string().nullish() }),
  project: z.object({ id: z.number() }),
  object_attributes: z.object({
    iid: z.number(),
    title: z.string().nullish(),
    action: z.string().optional(),
    author_id: z.number().nullish(),
    source_branch: z.string().nullish(),
    target_branch: z.string().nullish(),
    source_project_id: z.number().nullish(),
    target_project_id: z.number().nullish(),
    state: z.string().nullish(),
    draft: z.boolean().nullish(),
    oldrev: z.string().nullish(),
    last_commit: z.object({ id: z.string() }).nullish(),
  }),
  changes: z
    .object({
      draft: change(z.boolean()),
      target_branch: change(z.string()),
    })
    .nullish(),
});

const notePayload = z.object({
  object_kind: z.literal("note"),
  user: z.object({ id: z.number(), username: z.string().nullish() }).nullish(),
  project: z.object({ id: z.number() }),
  object_attributes: z.object({
    action: z.string().optional(),
    author_id: z.number(),
    noteable_type: z.string(),
    system: z.boolean().nullish(),
  }),
  merge_request: z
    .object({
      iid: z.number(),
      title: z.string().nullish(),
      author_id: z.number().nullish(),
    })
    .nullish(),
});

const gitlabPayload = z.discriminatedUnion("object_kind", [
  mergeRequestPayload,
  notePayload,
]);

export type ChangeRequestFields = {
  title: string | null;
  authorId: number | null;
  /** Set only when the author sent the webhook: `user` is whoever acted. */
  authorUsername: string | null;
  sourceBranch: string | null;
  targetBranch: string | null;
  headSha: string | null;
  state: string | null;
  draft: boolean | null;
  isFork: boolean | null;
};

export type Trigger = "review" | "reopen" | "cleanup";

export type IngressDecision =
  | { kind: "drop" }
  | {
      kind: "merge_request";
      iid: number;
      fields: ChangeRequestFields;
      store:
        | { outcome: "scheduled"; trigger: Trigger }
        | { outcome: "ignored" }
        | null;
    }
  | {
      kind: "note";
      iid: number;
      title: string | null;
      authorUsername: string | null;
    };

export type ParsedPayload = {
  projectExternalId: number;
  decide: (botUserId: number | null) => IngressDecision;
};

type MergeRequestPayload = z.infer<typeof mergeRequestPayload>;
type NotePayload = z.infer<typeof notePayload>;

/** The sender's username when the sender opened the Change Request. */
const authorUsername = (
  user: { id: number; username?: string | null } | null | undefined,
  authorId: number | null | undefined,
) => (user && user.id === authorId ? (user.username ?? null) : null);

function mergeRequestStore(
  payload: MergeRequestPayload,
): Extract<IngressDecision, { kind: "merge_request" }>["store"] {
  const attributes = payload.object_attributes;
  const draft = payload.changes?.draft;
  const targetBranch = payload.changes?.target_branch;
  switch (attributes.action) {
    case "open":
      return { outcome: "scheduled", trigger: "review" };
    case "reopen":
      return { outcome: "scheduled", trigger: "reopen" };
    case "merge":
    case "close":
      return { outcome: "scheduled", trigger: "cleanup" };
    case "update":
      if (attributes.oldrev) return { outcome: "scheduled", trigger: "review" };
      if (draft?.previous === true && draft.current === false)
        return { outcome: "scheduled", trigger: "review" };
      if (targetBranch !== undefined)
        return { outcome: "scheduled", trigger: "review" };
      if (draft?.current === true) return { outcome: "ignored" };
      return null;
    default:
      return null;
  }
}

function decideMergeRequest(
  payload: MergeRequestPayload,
  botUserId: number | null,
): IngressDecision {
  if (payload.user.id === botUserId) return { kind: "drop" };
  const attributes = payload.object_attributes;
  return {
    kind: "merge_request",
    iid: attributes.iid,
    fields: {
      title: attributes.title ?? null,
      authorId: attributes.author_id ?? null,
      authorUsername: authorUsername(payload.user, attributes.author_id),
      sourceBranch: attributes.source_branch ?? null,
      targetBranch: attributes.target_branch ?? null,
      headSha: attributes.last_commit?.id ?? null,
      state: attributes.state ?? null,
      draft: attributes.draft ?? null,
      isFork:
        attributes.source_project_id == null ||
        attributes.target_project_id == null
          ? null
          : attributes.source_project_id !== attributes.target_project_id,
    },
    store: mergeRequestStore(payload),
  };
}

function decideNote(
  payload: NotePayload,
  botUserId: number | null,
): IngressDecision {
  const attributes = payload.object_attributes;
  const mergeRequest = payload.merge_request;
  const stored =
    attributes.noteable_type === "MergeRequest" &&
    attributes.action === "create" &&
    attributes.system !== true &&
    attributes.author_id !== botUserId;
  return stored && mergeRequest
    ? {
        kind: "note",
        iid: mergeRequest.iid,
        title: mergeRequest.title ?? null,
        authorUsername: authorUsername(payload.user, mergeRequest.author_id),
      }
    : { kind: "drop" };
}

export function parseGitlabPayload(body: unknown): ParsedPayload | undefined {
  const parsed = gitlabPayload.safeParse(body);
  if (!parsed.success) return undefined;
  const payload = parsed.data;
  return {
    projectExternalId: payload.project.id,
    decide: (botUserId) =>
      payload.object_kind === "merge_request"
        ? decideMergeRequest(payload, botUserId)
        : decideNote(payload, botUserId),
  };
}
