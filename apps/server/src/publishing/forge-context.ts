import { type Result, trimSlashes } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import {
  type GitlabCapabilities,
  gitlabCapabilities,
} from "../forge/capabilities.ts";
import { gitlabClient } from "../forge/gitlab.ts";
import type { LiveStateReader } from "../scheduling/worker.ts";
import type { MergeRequestTarget } from "./publish-review.ts";

export type ForgeAccess = {
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
};

export type ForgeContext = MergeRequestTarget & {
  capabilities: GitlabCapabilities;
  projectRowId: number;
  baseUrl: string;
  token: string;
  botUsername: string | null;
  projectPath: string;
  defaultBranch: string | null;
  statusCommentId: number | null;
};

type Row = {
  iid: string;
  projectRowId: string;
  statusCommentId: string | null;
  externalId: string;
  path: string;
  defaultBranch: string | null;
  secretRef: string;
  botUserId: string | null;
  botUsername: string | null;
  baseUrl: string;
  version: string | null;
  metadata: unknown;
};

export async function forgeContext(
  sql: Sql,
  access: ForgeAccess,
  changeRequestId: number,
  signal: AbortSignal,
): Promise<Result<ForgeContext>> {
  const [row] = await sql<Row[]>`
    select cr.iid, p.id as "projectRowId", cr.status_comment_id as "statusCommentId",
           p.external_id as "externalId", p.path,
           p.default_branch as "defaultBranch", c.secret_ref as "secretRef",
           c.bot_user_id as "botUserId", c.bot_username as "botUsername",
           fi.base_url as "baseUrl",
           fi.version, fi.metadata
    from change_request cr
    join project p on p.id = cr.project_id
    join forge_credential c on c.id = p.credential_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where cr.id = ${changeRequestId}`;
  if (!row)
    return { ok: false, error: `change request ${changeRequestId} not found` };
  const token = access.env[row.secretRef];
  if (token === undefined)
    return {
      ok: false,
      error: `environment variable ${row.secretRef} is not set`,
    };
  if (row.botUserId === null)
    return { ok: false, error: "the credential's Bot User is not known yet" };
  return {
    ok: true,
    value: {
      forge: gitlabClient(row.baseUrl, token, { signal, fetch: access.fetch }),
      projectId: Number(row.externalId),
      iid: Number(row.iid),
      botUserId: Number(row.botUserId),
      capabilities: gitlabCapabilities(row.version, row.metadata),
      projectRowId: Number(row.projectRowId),
      baseUrl: row.baseUrl,
      token,
      botUsername: row.botUsername,
      projectPath: row.path,
      defaultBranch: row.defaultBranch,
      statusCommentId:
        row.statusCommentId === null ? null : Number(row.statusCommentId),
    },
  };
}

export function gitlabLiveState(
  sql: Sql,
  access: ForgeAccess,
): LiveStateReader {
  return async (changeRequest, signal) => {
    const context = await forgeContext(sql, access, changeRequest.id, signal);
    if (!context.ok) return context;
    const { forge, projectId, iid } = context.value;
    const read = await forge.mergeRequest(projectId, iid);
    if (!read.ok) return read;
    return {
      ok: true,
      value: {
        state: read.value.state,
        draft: read.value.draft,
        headSha: read.value.sha,
        baseSha: read.value.diff_refs?.base_sha ?? null,
      },
    };
  };
}

const webBase = (context: ForgeContext) =>
  `${trimSlashes(context.baseUrl)}/${context.projectPath}`;

/** A Change Request's page on the Forge. */
export const changeRequestUrl = (
  baseUrl: string,
  projectPath: string,
  iid: number,
) => `${trimSlashes(baseUrl)}/${projectPath}/-/merge_requests/${iid}`;

export const noteUrl = (context: ForgeContext, noteId: number) =>
  `${webBase(context)}/-/merge_requests/${context.iid}#note_${noteId}`;

export const commitUrl = (context: ForgeContext, sha: string) =>
  `${webBase(context)}/-/commit/${sha}`;
