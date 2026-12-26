import {
  type DiffLineIndex,
  diffLineIndex,
  type EngineEvent,
  type Finding,
  findingSchema,
  formatLineRanges,
  type GuideRow,
  learningProposalSchema,
  numberDiffPatch,
  type ReviewerGuide,
  type RunSnapshot,
  resolutionSchema,
  reviewerGuideSchema,
} from "@crunch-it/core";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

type Emit = (event: EngineEvent) => void;

// biome-ignore lint/suspicious/noExplicitAny: parameters are plain JSON Schema, validated again with Zod.
type AnyTool = ToolDefinition<any, any>;

const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
  details: undefined,
});

function tool<S extends z.ZodType>(spec: {
  name: string;
  description: string;
  schema: S;
  run: (params: z.infer<S>) => string;
}): AnyTool {
  return {
    name: spec.name,
    label: spec.name,
    description: spec.description,
    promptSnippet: spec.description,
    parameters: z.toJSONSchema(spec.schema, { io: "input" }),
    async execute(_id, params) {
      const parsed = spec.schema.safeParse(params);
      if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
      return text(spec.run(parsed.data));
    },
  };
}

/** A Thread's notes as the model reads them, with its own marked. */
export const shownNotes = (thread: RunSnapshot["threads"][number]) =>
  thread.notes.map(({ author, you, body }) => ({
    author: you ? `${author} (you)` : author,
    body,
  }));

export function renderDiff(
  snapshot: RunSnapshot,
  selection?: { path?: string; paths?: string[] },
): string {
  const combined = [
    ...(selection?.path !== undefined ? [selection.path] : []),
    ...(selection?.paths ?? []),
  ];
  const wanted = combined.length > 0 ? new Set(combined) : undefined;
  const files = snapshot.diff.filter(
    (file) =>
      wanted === undefined ||
      (file.newPath !== null && wanted.has(file.newPath)) ||
      (file.oldPath !== null && wanted.has(file.oldPath)),
  );
  if (files.length === 0) return "No changes for that path.";
  return files
    .map((file) => {
      const header = `--- ${file.oldPath === null ? "/dev/null" : `a/${file.oldPath}`}\n+++ ${file.newPath === null ? "/dev/null" : `b/${file.newPath}`}`;
      if (file.patch === "") return `${header}\n(no text diff)`;
      return `${header}\n${numberDiffPatch(file.patch)}`;
    })
    .join("\n");
}

/** Compact manifest of the files in this Review's diff (or one cohort), with line counts and open Findings. */
export function diffManifest(
  snapshot: RunSnapshot,
  cohort?: { index: number; total: number; totalDiffFiles: number },
): string {
  if (snapshot.diff.length === 0) return "";
  const openByPath = new Map<string, number>();
  for (const finding of snapshot.openFindings.filter((f) => !f.threadResolved))
    openByPath.set(finding.path, (openByPath.get(finding.path) ?? 0) + 1);
  const lines = snapshot.diff.map((file) => {
    const label =
      file.oldPath !== null &&
      file.newPath !== null &&
      file.oldPath !== file.newPath
        ? `${file.oldPath} -> ${file.newPath}`
        : (file.newPath ?? file.oldPath ?? "(unknown)");
    const open =
      (file.newPath !== null ? (openByPath.get(file.newPath) ?? 0) : 0) +
      (file.oldPath !== null && file.oldPath !== file.newPath
        ? (openByPath.get(file.oldPath) ?? 0)
        : 0);
    const openTag = open > 0 ? ` [${open} open]` : "";
    if (file.patch === "") return `- \`${label}\` (no text diff)${openTag}`;
    const index = diffLineIndex(file.patch);
    let added = 0;
    let removed = 0;
    for (const line of index.byNew.values())
      if (line.old === undefined) added++;
    for (const line of index.byOld.values())
      if (line.new === undefined) removed++;
    return `- \`${label}\` (+${added}/-${removed})${openTag}`;
  });
  const header = cohort
    ? `Cohort ${cohort.index} of ${cohort.total} — files in this cohort's diff (other files of this change are reviewed in separate cohorts; use \`read\`, \`grep\`, or \`ast_search\` to inspect cross-cohort callers):`
    : "Files in this Review's diff (call `get_diff` for the whole diff, or pass `paths` to read a subset at a time on large changes):";
  const parts = [header, lines.join("\n")];
  const totalInReview = cohort?.totalDiffFiles ?? snapshot.diff.length;
  const extra = snapshot.changedFiles.length - totalInReview;
  if (extra > 0)
    parts.push(
      `${extra} other ${extra === 1 ? "file of this change is" : "files of this change are"} not in this diff (reviewed earlier or omitted due to size limits).`,
    );
  return parts.join("\n");
}

const relativePath = z
  .string()
  .refine(
    (path) => !path.startsWith("/") && !path.split("/").includes(".."),
    "must be a path relative to the repository root",
  );

const diffPrefixPattern = /^\s*(?:\d+\s+\d+\s*\|[ +-]|\d+\s*\|\s*[+-])/;

function hasCopiedDiffPrefix(suggestion: string): boolean {
  return suggestion.split("\n").some((line) => diffPrefixPattern.test(line));
}

export function submittedFinding(suggestionMaxLines: number) {
  return findingSchema
    .extend({ path: relativePath })
    .refine((finding) => finding.endLine >= finding.startLine, {
      message: "endLine must not be before startLine",
      path: ["endLine"],
    })
    .refine(
      (finding) => finding.suggestion === undefined || finding.side === "new",
      {
        message: "a suggestion applies to the new side only",
        path: ["suggestion"],
      },
    )
    .refine(
      (finding) =>
        finding.suggestion === undefined ||
        finding.suggestion.split("\n").length <= suggestionMaxLines,
      {
        message: `a suggestion has at most ${suggestionMaxLines} lines`,
        path: ["suggestion"],
      },
    )
    .refine(
      (finding) =>
        finding.suggestion === undefined ||
        !hasCopiedDiffPrefix(finding.suggestion),
      {
        message:
          "suggestion must contain replacement code only, without diff line-number prefixes",
        path: ["suggestion"],
      },
    );
}

type IndexedDiffFile = {
  oldPath: string | null;
  newPath: string | null;
  index: DiffLineIndex;
};

/**
 * Validates that a Finding's path, side, and line range fall inside a diff
 * hunk of `snapshot.diff`, returning an actionable error message when not.
 */
export function createAnchorValidator(snapshot: RunSnapshot) {
  const byNew = new Map<string, IndexedDiffFile>();
  const byOld = new Map<string, IndexedDiffFile>();
  for (const file of snapshot.diff) {
    const entry: IndexedDiffFile = {
      oldPath: file.oldPath,
      newPath: file.newPath,
      index: diffLineIndex(file.patch),
    };
    if (file.newPath !== null) byNew.set(file.newPath, entry);
    if (file.oldPath !== null) byOld.set(file.oldPath, entry);
  }

  return (
    finding: Pick<Finding, "path" | "side" | "startLine" | "endLine">,
  ) => {
    const sideMap = finding.side === "new" ? byNew : byOld;
    const otherMap = finding.side === "new" ? byOld : byNew;
    const entry = sideMap.get(finding.path);
    if (entry === undefined) {
      const other = otherMap.get(finding.path);
      if (other !== undefined) {
        if (
          other.oldPath !== null &&
          other.newPath !== null &&
          other.oldPath !== other.newPath
        )
          return `"${finding.path}" was renamed: use "${other.newPath}" for side "new" or "${other.oldPath}" for side "old".`;
        return `"${finding.path}" has no "${finding.side}" side in this diff; use side "${finding.side === "new" ? "old" : "new"}".`;
      }
      const available = [...sideMap.keys()];
      const shown = available.slice(0, 20).join(", ");
      const more =
        available.length > 20 ? `, ... (${available.length - 20} more)` : "";
      return `"${finding.path}" is not in this diff on side "${finding.side}". Available paths: ${shown || "none"}${more}.`;
    }
    const lines =
      finding.side === "new" ? entry.index.byNew : entry.index.byOld;
    for (let line = finding.startLine; line <= finding.endLine; line++) {
      if (!lines.has(line)) {
        const range =
          finding.startLine === finding.endLine
            ? `Line ${finding.startLine}`
            : `Lines ${finding.startLine}-${finding.endLine}`;
        return `${range} on side "${finding.side}" of "${finding.path}" is outside the diff hunks (a range cannot span two hunks). Valid ranges: new: ${formatLineRanges(entry.index.byNew.keys())}; old: ${formatLineRanges(entry.index.byOld.keys())}.`;
      }
    }
    return undefined;
  };
}

export function snapshotTools(
  snapshot: RunSnapshot,
  fullSnapshot = snapshot,
): AnyTool[] {
  return [
    tool({
      name: "get_diff",
      description:
        "Get the unified diff under review with explicit old and new line numbers (`old new | <line>`), for every changed file, one path, or a list of paths.",
      schema: z.strictObject({
        path: z.string().optional(),
        paths: z.array(z.string().min(1)).optional(),
      }),
      run: ({ path, paths }) => {
        const scoped =
          path !== undefined || (paths !== undefined && paths.length > 0)
            ? fullSnapshot
            : snapshot;
        return renderDiff(scoped, { path, paths });
      },
    }),
    tool({
      name: "list_threads",
      description:
        "List every discussion on the change and the Findings from earlier Reviews to judge, as JSON. An author marked `(you)` is you; `resolvedBy` says whether you resolved a thread, because the problem was fixed, or a person did.",
      schema: z.strictObject({}),
      run: () =>
        JSON.stringify({
          // `asks` stays out: only the reply prompt says which notes to answer.
          threads: snapshot.threads.map((thread) => ({
            ...thread,
            notes: shownNotes(thread),
          })),
          openFindings: snapshot.openFindings,
        }),
    }),
  ];
}

/** `resolvable` widens `resolve_finding` past the snapshot: the last cohort's session can also settle Findings the others left unjudged. */
export function findingTools(
  snapshot: RunSnapshot,
  emit: Emit,
  resolvable = snapshot,
): AnyTool[] {
  const validateAnchor = createAnchorValidator(snapshot);
  const judgeable = new Set(resolvable.openFindings.map((f) => f.id));
  return [
    tool({
      name: "submit_finding",
      description:
        "Report one issue in the change. Lines must fall inside a diff hunk on the given side. A suggestion replaces lines startLine to endLine on the new side.",
      schema: submittedFinding(snapshot.config.suggestionMaxLines),
      run: (finding) => {
        const anchorError = validateAnchor(finding);
        if (anchorError !== undefined) throw new Error(anchorError);
        emit({ version: 1, type: "finding", finding });
        return "Finding recorded.";
      },
    }),
    tool({
      name: "resolve_finding",
      description:
        "Say whether a Finding from an earlier Review is fixed or still there. Findings you do not report stay as they are.",
      schema: resolutionSchema.refine(
        ({ findingId }) => judgeable.has(findingId),
        {
          message: "not an earlier Finding you were given to judge",
          path: ["findingId"],
        },
      ),
      run: (resolution) => {
        emit({ version: 1, type: "resolution", resolution });
        return "Resolution recorded.";
      },
    }),
  ];
}

export type JudgeDecision = {
  verdict: "keep" | "drop" | "revise";
  reason: string;
  finding?: Finding;
};

/**
 * `judge_finding` for the opt-in verification pass: lets an independent session
 * keep, drop, or revise each candidate Finding by id, validating any revised
 * Finding with the same schema and diff-hunk anchor checks as `submit_finding`.
 */
export function judgeTools(
  snapshot: RunSnapshot,
  candidates: readonly { id: number; finding: Finding }[],
  decisions: Map<number, JudgeDecision>,
): AnyTool[] {
  const knownIds = new Set(candidates.map((c) => c.id));
  const validateAnchor = createAnchorValidator(snapshot);
  const schema = z
    .strictObject({
      id: z.number().int().positive(),
      verdict: z.enum(["keep", "drop", "revise"]),
      reason: z.string().trim().min(1).max(300),
      finding: submittedFinding(snapshot.config.suggestionMaxLines).optional(),
    })
    .refine(({ id }) => knownIds.has(id), {
      message: "not a candidate Finding id",
      path: ["id"],
    })
    .refine(
      ({ verdict, finding }) => verdict !== "revise" || finding !== undefined,
      {
        message: 'verdict "revise" requires a corrected finding',
        path: ["finding"],
      },
    )
    .refine(
      ({ verdict, finding }) => verdict === "revise" || finding === undefined,
      {
        message: 'only verdict "revise" accepts a finding',
        path: ["finding"],
      },
    );
  return [
    tool({
      name: "judge_finding",
      description:
        "Record your verification verdict (keep, drop, or revise) for one candidate Finding by id. A later call for the same id replaces the earlier one.",
      schema,
      run: ({ id, verdict, reason, finding }) => {
        if (finding !== undefined) {
          const anchorError = validateAnchor(finding);
          if (anchorError !== undefined) throw new Error(anchorError);
        }
        decisions.set(id, { verdict, reason, finding });
        return `Verdict ${verdict} recorded for candidate #${id}.`;
      },
    }),
  ];
}

/**
 * `submit_reply` for reply Runs: the text it receives is posted as is, so the
 * answer does not depend on what the model writes around it. Each discussion
 * has its own session, and the tool answers only that discussion, once. The
 * reply is emitted right away, so a cap reached on a later turn keeps it.
 */
export function replyTools(
  discussionId: string,
  replies: Map<string, string>,
  emit: Emit,
): AnyTool[] {
  return [
    tool({
      name: "submit_reply",
      description:
        "Post your reply in the discussion you are answering. The text is posted unchanged as your note in the thread. Call it once.",
      schema: z
        .strictObject({ text: z.string().trim().min(1) })
        .refine(() => !replies.has(discussionId), {
          message: "you already replied in this discussion",
        }),
      run: ({ text }) => {
        replies.set(discussionId, text);
        emit({ version: 1, type: "reply", discussionId, text });
        return "Reply recorded. You are done.";
      },
    }),
  ];
}

const guideFields: Record<GuideRow, (keyof ReviewerGuide)[]> = {
  effort: ["effort", "effortReason"],
  risk: ["risk", "riskReason"],
  focusFiles: ["focusFiles"],
  tests: ["tests", "testsReason"],
};

/** The rows the config turns on, without focus files when no changed file is left to name. */
export function askedGuideRows(snapshot: RunSnapshot): GuideRow[] {
  return snapshot.config.reviewerGuide.filter(
    (row) => row !== "focusFiles" || snapshot.changedFiles.length > 0,
  );
}

/** The asked rows, each required. */
function guideSchema(snapshot: RunSnapshot) {
  const shape = reviewerGuideSchema.required().shape;
  const fields = askedGuideRows(snapshot).flatMap((row) => guideFields[row]);
  const changed = new Set(snapshot.changedFiles.map((file) => file.path));
  return z
    .strictObject(
      Object.fromEntries(fields.map((field) => [field, shape[field]])),
    )
    .transform((guide) => reviewerGuideSchema.parse(guide))
    .refine(
      (guide) => guide.focusFiles?.every((path) => changed.has(path)) ?? true,
      {
        message: "focusFiles must be files of this change",
        path: ["focusFiles"],
      },
    )
    .refine(
      (guide) =>
        guide.focusFiles === undefined ||
        new Set(guide.focusFiles).size === guide.focusFiles.length,
      { message: "focusFiles must not repeat a file", path: ["focusFiles"] },
    );
}

export function guideTools(snapshot: RunSnapshot, emit: Emit): AnyTool[] {
  if (askedGuideRows(snapshot).length === 0) return [];
  return [
    tool({
      name: "list_changed_files",
      description:
        "List every file of the whole change with its added and removed lines, as JSON. An incremental review's diff covers only part of them.",
      schema: z.strictObject({}),
      run: () => JSON.stringify(snapshot.changedFiles),
    }),
    tool({
      name: "submit_reviewer_guide",
      description:
        "Report the reviewer guide for the whole change once, after the Findings. A later call replaces an earlier one.",
      schema: guideSchema(snapshot),
      run: (guide) => {
        emit({ version: 1, type: "guide", guide });
        return "Reviewer guide recorded.";
      },
    }),
  ];
}

/**
 * `report_applied_learnings` for every Run with Learnings, and
 * `propose_learning` for a review Run offered dismissed Findings.
 */
export function learningTools(
  snapshot: RunSnapshot,
  emit: Emit,
  reviews: boolean,
): AnyTool[] {
  const known = new Set(snapshot.learnings.map((learning) => learning.id));
  const dismissed = new Set(snapshot.dismissedFindings.map((f) => f.id));
  const tools: AnyTool[] = [];
  if (known.size > 0)
    tools.push(
      tool({
        name: "report_applied_learnings",
        description:
          "Report the ids of the rules from the team that shaped your work. Call it once you know them; ids add up across calls.",
        schema: z.strictObject({
          ids: z
            .array(z.number().int())
            .refine((ids) => ids.every((id) => known.has(id)), {
              message: "not a Learning of this Run",
            }),
        }),
        run: ({ ids }) => {
          emit({ version: 1, type: "learnings_applied", ids });
          return "Applied Learnings recorded.";
        },
      }),
    );
  if (reviews && dismissed.size > 0)
    tools.push(
      tool({
        name: "propose_learning",
        description:
          "Propose one rule for the team from a Finding people dismissed, such as a convention of this Project. A Maintainer confirms it before it applies. A later call for the same Finding replaces the earlier one.",
        schema: learningProposalSchema.refine(
          ({ findingId }) => dismissed.has(findingId),
          { message: "not a dismissed Finding", path: ["findingId"] },
        ),
        run: (proposal) => {
          emit({ version: 1, type: "learning_proposal", proposal });
          return "Proposal recorded.";
        },
      }),
    );
  return tools;
}
