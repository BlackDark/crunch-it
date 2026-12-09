import { z } from "zod";
import { branchRef } from "./branch-ref.ts";
import { guideRows, severities } from "./run-protocol.ts";

const contextRef = z
  .string()
  .refine(
    (ref) => ref === "target" || ref === "head" || branchRef(ref).ok,
    "must be target, head or a valid branch name",
  );

export const configLayerShape = {
  language: z.string().min(1),
  instructions: z.string(),
  review: z
    .strictObject({
      minSeverity: z.enum(severities),
      requestChangesAt: z.enum(severities),
      maxFindings: z.number().int().positive(),
      suggestionMaxLines: z.number().int().nonnegative(),
      ignoreGlobs: z.array(z.string().min(1)),
      pathInstructions: z.array(
        z.strictObject({
          path: z.string().min(1),
          instructions: z.string().min(1),
        }),
      ),
    })
    .partial(),
  autoReview: z
    .strictObject({
      ignoreAuthors: z.array(z.string().min(1)),
      ignoreLabels: z.array(z.string().min(1)),
    })
    .partial(),
  context: z.strictObject({ ref: contextRef }).partial(),
  web: z.strictObject({ enabled: z.boolean() }).partial(),
  approval: z.strictObject({ enabled: z.boolean() }).partial(),
  statusComment: z
    .strictObject({
      reviewerGuide: z
        .strictObject(
          Object.fromEntries(guideRows.map((row) => [row, z.boolean()])) as {
            [row in (typeof guideRows)[number]]: z.ZodBoolean;
          },
        )
        .partial(),
    })
    .partial(),
  labels: z.strictObject({ effort: z.boolean() }).partial(),
  /** Experimental. Layers merge with AND: any layer can turn Learnings off. */
  learnings: z.strictObject({ enabled: z.boolean() }).partial(),
};

export const configLayerSchema = z.strictObject(configLayerShape).partial();
export type ConfigLayer = z.infer<typeof configLayerSchema>;
