import {
  type EngineEvent,
  findingSchema,
  type GuideRow,
  learningProposalSchema,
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

const touchedPaths = (snapshot: RunSnapshot) =>
  new Set(
    snapshot.diff.flatMap((file) =>
      [file.oldPath, file.newPath].filter((path) => path !== null),
    ),
  );

function renderDiff(snapshot: RunSnapshot, path: string | undefined) {
  const files = snapshot.diff.filter(
    (file) =>
      path === undefined || file.newPath === path || file.oldPath === path,
  );
  if (files.length === 0) return "No changes for that path.";
  return files
    .map(
      (file) =>
        `--- ${file.oldPath === null ? "/dev/null" : `a/${file.oldPath}`}\n+++ ${file.newPath === null ? "/dev/null" : `b/${file.newPath}`}\n${file.patch}`,
    )
    .join("\n");
}

const relativePath = z
  .string()
  .refine(
    (path) => !path.startsWith("/") && !path.split("/").includes(".."),
    "must be a path relative to the repository root",
  );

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
    );
}

export function snapshotTools(snapshot: RunSnapshot): AnyTool[] {
  return [
    tool({
      name: "get_diff",
      description:
        "Get the unified diff under review, for every changed file or for one path.",
      schema: z.strictObject({ path: z.string().optional() }),
      run: ({ path }) => renderDiff(snapshot, path),
    }),
    tool({
      name: "list_threads",
      description:
        "List the review threads on the change and the open Findings from earlier Reviews, as JSON.",
      schema: z.strictObject({}),
      run: () =>
        JSON.stringify({
          threads: snapshot.threads,
          openFindings: snapshot.openFindings,
        }),
    }),
  ];
}

export function findingTools(snapshot: RunSnapshot, emit: Emit): AnyTool[] {
  const touched = touchedPaths(snapshot);
  const openFindings = new Map(
    snapshot.openFindings.map((finding) => [finding.id, finding]),
  );
  return [
    tool({
      name: "submit_finding",
      description:
        "Report one issue in the change. Lines refer to the given side of the diff. A suggestion replaces lines startLine to endLine on the new side.",
      schema: submittedFinding(snapshot.config.suggestionMaxLines),
      run: (finding) => {
        emit({ version: 1, type: "finding", finding });
        return "Finding recorded.";
      },
    }),
    tool({
      name: "resolve_finding",
      description:
        "Mark an open Finding from an earlier Review in a changed file as fixed or still open. Findings you do not report stay open.",
      schema: resolutionSchema.refine(
        ({ findingId }) => {
          const finding = openFindings.get(findingId);
          return finding !== undefined && touched.has(finding.path);
        },
        {
          message: "not an open Finding in a changed file",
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

/**
 * `submit_reply` for reply Runs: the text it receives is posted as is, so the
 * answer does not depend on what the model writes around it. The engine asks
 * about one discussion at a time, and the tool answers that one, once.
 */
export function replyTools(
  current: () => string | undefined,
  replies: Map<string, string>,
): AnyTool[] {
  return [
    tool({
      name: "submit_reply",
      description:
        "Post your reply in the discussion you are answering. The text is posted unchanged as your note in the thread. Call it once.",
      schema: z
        .strictObject({ text: z.string().trim().min(1) })
        .refine(() => !replies.has(current() ?? ""), {
          message: "you already replied in this discussion",
        }),
      run: ({ text }) => {
        const discussionId = current();
        if (discussionId !== undefined) replies.set(discussionId, text);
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
