import type { Result, RunSnapshot } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import type { GitlabDiff } from "../forge/gitlab.ts";
import type { MergeRequestTarget } from "./publish-review.ts";

type SnapshotFinding = RunSnapshot["openFindings"][number];

/** Findings stored before titles were trimmed may lack a usable title and category. */
async function storedFindings(
  sql: Sql,
  changeRequestId: number,
  state: "open" | "dismissed",
): Promise<SnapshotFinding[]> {
  const rows = await sql<
    (Omit<SnapshotFinding, "title"> & { title: string | null })[]
  >`
    select id::text, severity, title, category, path, start_line as "startLine",
           end_line as "endLine", side, message
    from finding where change_request_id = ${changeRequestId} and state = ${state}
    order by id`;
  return rows.map(({ title, category, ...finding }) => ({
    ...finding,
    title: (title ?? "").trim() || category.trim() || "finding",
    category: category.trim() || "other",
  }));
}

export const openFindings = (sql: Sql, changeRequestId: number) =>
  storedFindings(sql, changeRequestId, "open");

/**
 * Findings whose thread a person resolved, a fix as often as a dismissal, and
 * that no completed Review was asked about since they were last open.
 */
async function resolvedByPerson(sql: Sql, changeRequestId: number) {
  const rows = await sql<{ id: string }[]>`
    select f.id::text from finding f
    where f.change_request_id = ${changeRequestId} and f.state = 'dismissed'
      and not exists (
        select from run asked
        where asked.change_request_id = f.change_request_id
          and asked.state = 'completed'
          and asked.plan->'askedResolved' ? f.id::text
          and not exists (
            select from run later
            where later.change_request_id = f.change_request_id
              and later.id > asked.id and later.state = 'completed'
              and later.plan->'weighed' ? f.id::text))`;
  if (rows.length === 0) return [];
  const waiting = new Set(rows.map((row) => row.id));
  const dismissed = await storedFindings(sql, changeRequestId, "dismissed");
  return dismissed
    .filter((finding) => waiting.has(finding.id))
    .map((finding) => ({ ...finding, threadResolved: true as const }));
}

export const diffPaths = (diffs: readonly GitlabDiff[]) =>
  new Set(diffs.flatMap((file) => [file.old_path, file.new_path]));

type LeftFile = "taken_back" | "gone" | "changed";

/** Why a file is not in the merge request diff; `changed` when GitLab left it out. */
async function leftFile(
  target: MergeRequestTarget,
  path: string,
  refs: { headSha: string; baseSha: string },
): Promise<Result<LeftFile>> {
  const at = async (ref: string): Promise<Result<string | undefined>> => {
    const read = await target.forge.fileRaw(target.projectId, path, ref);
    if (read.ok) return read;
    return read.status === 404 ? { ok: true, value: undefined } : read;
  };
  const [head, base] = await Promise.all([at(refs.headSha), at(refs.baseSha)]);
  if (!head.ok) return head;
  if (!base.ok) return base;
  if (head.value !== base.value) return { ok: true, value: "changed" };
  return { ok: true, value: head.value === undefined ? "gone" : "taken_back" };
}

export type FindingsToJudge = {
  /** What the engine is asked about. */
  ask: SnapshotFinding[];
  /** Open Findings whose file the merge request no longer changes: fixed without asking. */
  takenBack: string[];
};

/**
 * The earlier Findings this Review settles. The engine judges those in the
 * files it reviews, and those whose file is gone while the reviewed diff adds
 * one, because it may have been renamed.
 */
export async function findingsToJudge(
  sql: Sql,
  target: MergeRequestTarget,
  changeRequestId: number,
  change: {
    refs: { headSha: string; baseSha: string };
    /** The whole merge request diff. */
    diffs: readonly GitlabDiff[];
    /** The files of the diff the engine reviews. */
    touchedPaths: readonly string[];
    addsFile: boolean;
  },
): Promise<Result<FindingsToJudge>> {
  const open = await openFindings(sql, changeRequestId);
  const touched = new Set(change.touchedPaths);
  const inDiff = diffPaths(change.diffs);
  const left = new Map<string, LeftFile>();
  for (const { path } of open) {
    if (touched.has(path) || inDiff.has(path) || left.has(path)) continue;
    const read = await leftFile(target, path, change.refs);
    if (!read.ok) return read;
    left.set(path, read.value);
  }
  const mayHaveMoved = (path: string) =>
    left.get(path) === "gone" && change.addsFile;
  const resolved =
    touched.size > 0 ? await resolvedByPerson(sql, changeRequestId) : [];
  return {
    ok: true,
    value: {
      ask: [
        ...open.filter((f) => touched.has(f.path) || mayHaveMoved(f.path)),
        ...resolved.filter((f) => touched.has(f.path)),
      ],
      takenBack: open
        .filter(({ path }) => {
          const why = left.get(path);
          return why === "taken_back" || (why === "gone" && !change.addsFile);
        })
        .map((f) => f.id),
    },
  };
}
