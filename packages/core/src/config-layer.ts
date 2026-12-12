import { z } from "zod";
import { branchRef } from "./branch-ref.ts";
import { guideRows, severities } from "./run-protocol.ts";

const contextRef = z
  .string()
  .refine(
    (ref) => ref === "target" || ref === "head" || branchRef(ref).ok,
    "must be target, head or a valid branch name",
  );

export const builtInChecklistNames = [
  "security",
  "database-migrations",
  "api-contracts",
  "concurrency-and-state",
  "ci-and-docker",
  "tests",
] as const;
export type BuiltInChecklistName = (typeof builtInChecklistNames)[number];

const guideRowDescriptions = {
  effort: "Reviewer Guide: the estimated review effort.",
  risk: "Reviewer Guide: the main risks of the change.",
  focusFiles: "Reviewer Guide: the files to read first.",
  tests: "Reviewer Guide: whether the change is tested.",
} satisfies Record<(typeof guideRows)[number], string>;

export const configLayerShape = {
  language: z
    .string()
    .min(1)
    .describe("Language of Findings, replies and the Status Comment."),
  instructions: z
    .string()
    .describe(
      "Extra guidance for the reviewer; every layer's text is appended.",
    ),
  review: z
    .strictObject({
      minSeverity: z
        .enum(severities)
        .describe("Lowest severity a Review publishes."),
      requestChangesAt: z
        .enum(severities)
        .describe("Lowest severity of an open Finding that requests changes."),
      maxFindings: z
        .number()
        .int()
        .positive()
        .describe(
          "Most Findings one Review publishes, highest severity first.",
        ),
      suggestionMaxLines: z
        .number()
        .int()
        .nonnegative()
        .describe(
          "Longest committable suggestion, in lines; 0 turns suggestions off.",
        ),
      ignoreGlobs: z
        .array(z.string().min(1))
        .describe(
          "Files left out of Reviews; adds to the lists of lower layers.",
        ),
      pathInstructions: z
        .array(
          z.strictObject({
            path: z.string().min(1),
            instructions: z.string().min(1),
          }),
        )
        .describe("Guidance for files matching a glob; appended per layer."),
      verify: z
        .boolean()
        .describe(
          "Runs a fresh-session verification pass over candidate Findings to drop false positives and recalibrate severity.",
        ),
      checklists: z
        .strictObject({
          disable: z
            .array(z.enum(builtInChecklistNames))
            .describe(
              "Built-in review checklists to disable; adds to the lists of lower layers.",
            ),
        })
        .partial()
        .describe("Controls for built-in deterministic review checklists."),
    })
    .partial(),
  autoReview: z
    .strictObject({
      ignoreAuthors: z
        .array(z.string().min(1))
        .describe("Usernames whose Change Requests get no automatic Review."),
      ignoreLabels: z
        .array(z.string().min(1))
        .describe("Labels that stop automatic Reviews."),
    })
    .partial(),
  context: z
    .strictObject({
      ref: contextRef.describe(
        "Where AGENTS.md and skills come from: target, head or a branch name.",
      ),
    })
    .partial(),
  web: z
    .strictObject({
      enabled: z
        .boolean()
        .describe("Lets the reviewer use web tools, if the host allows them."),
    })
    .partial(),
  approval: z
    .strictObject({
      enabled: z
        .boolean()
        .describe("Approves when no Finding is open, if the host allows it."),
    })
    .partial(),
  statusComment: z
    .strictObject({
      reviewerGuide: z
        .strictObject(
          Object.fromEntries(
            guideRows.map((row) => [
              row,
              z.boolean().describe(guideRowDescriptions[row]),
            ]),
          ) as {
            [row in (typeof guideRows)[number]]: z.ZodBoolean;
          },
        )
        .partial(),
    })
    .partial(),
  labels: z
    .strictObject({
      effort: z
        .boolean()
        .describe("Sets an effort label on the Change Request."),
    })
    .partial(),
  /** Experimental. Layers merge with AND: any layer can turn Learnings off. */
  learnings: z
    .strictObject({
      enabled: z
        .boolean()
        .describe(
          "Uses and proposes Learnings; any layer can turn it off for the layers above.",
        ),
    })
    .partial(),
};

export const configLayerSchema = z.strictObject(configLayerShape).partial();
export type ConfigLayer = z.infer<typeof configLayerSchema>;
