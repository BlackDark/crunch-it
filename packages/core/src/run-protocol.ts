import { z } from "zod";

export const runProtocolVersion = 1;

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

/** pi's reasoning levels; the provider clamps a level the model lacks. */
export const thinkingLevels = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
const thinking = z.enum(thinkingLevels).default("off");
const lineNumber = z.number().int().positive();

export const modelRoles = ["review", "summary"] as const;
export type ModelRole = (typeof modelRoles)[number];

const endpointModelSchema = z.strictObject({
  baseUrl: z.url({ protocol: /^https?$/ }),
  model: z.string().min(1),
  /** Name of the environment variable that holds the key; never the key. */
  apiKeyEnv: envName,
  contextWindow: z.number().int().positive().default(128_000),
  maxTokens: z.number().int().positive().default(8_192),
  thinking,
});

/** A provider pi knows by name, such as `anthropic`, with its own API. */
const namedProviderModelSchema = z.strictObject({
  provider: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  model: z.string().min(1),
  apiKeyEnv: envName,
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
  thinking,
});

export const engineModelSchema = z.union([
  endpointModelSchema,
  namedProviderModelSchema,
]);
export type EngineModel = z.input<typeof engineModelSchema>;

export const priceSchema = z.strictObject({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cacheRead: z.number().nonnegative(),
  cacheWrite: z.number().nonnegative(),
});
/** USD per million tokens. */
export type Price = z.infer<typeof priceSchema>;

export const runKinds = ["review", "full_review", "reply"] as const;

export const engineStartSchema = z.strictObject({
  type: z.literal("start"),
  version: z.literal(runProtocolVersion),
  kind: z.enum(runKinds),
  runDir: z.string().min(1),
  models: z.strictObject({
    review: engineModelSchema,
    summary: engineModelSchema,
  }),
  caps: z.strictObject({
    maxTurns: z.number().int().positive(),
    maxTokens: z.number().int().positive(),
  }),
  profile: z.strictObject({
    /** Package directories of the active Pi Profile, loaded by path. */
    packageDirs: z.array(z.string().min(1)),
    agentsMd: z.string().min(1).optional(),
    /** Files copied into the Run's agent directory, such as an extension's config. */
    agentFiles: z.array(z.string().min(1)).default([]),
  }),
  /** Profile tools besides the engine's own that the Run may call: the web tools its config allows. */
  webTools: z.array(z.string().min(1)).default([]),
  /** The Threads a reply Run answers, one reply each. */
  discussionIds: z.array(z.string().min(1)),
  simulated: z.boolean(),
});
export type EngineStart = z.input<typeof engineStartSchema>;

/** Worker to runner after `start`: kill the Run's engine now. */
export const engineCancelSchema = z.strictObject({
  version: z.literal(runProtocolVersion),
  type: z.literal("cancel"),
});
export type EngineCancel = z.infer<typeof engineCancelSchema>;

/** The longest Learning text. */
export const maxLearningLength = 500;

export const learningProposalSchema = z.strictObject({
  findingId: z.string().min(1),
  text: z
    .string()
    .trim()
    .min(1)
    .max(maxLearningLength)
    .refine((text) => !text.includes("\u0000"), "must not contain NUL"),
});
export type LearningProposal = z.infer<typeof learningProposalSchema>;

export const builtInChecklistNames = [
  "security",
  "database-migrations",
  "api-contracts",
  "concurrency-and-state",
  "ci-and-docker",
  "tests",
] as const;
export type BuiltInChecklistName = (typeof builtInChecklistNames)[number];

export const severities = ["critical", "high", "medium", "low", "nit"] as const;
export type Severity = (typeof severities)[number];
export const sides = ["old", "new"] as const;

export const findingSchema = z.strictObject({
  severity: z.enum(severities),
  /** A short name for the problem, shown as the Finding's heading. */
  title: z.string().trim().min(1).max(80),
  category: z.string().min(1).max(64),
  path: z.string().min(1),
  startLine: lineNumber,
  endLine: lineNumber,
  side: z.enum(sides),
  message: z.string().min(1),
  suggestion: z.string().optional(),
});
export type Finding = z.infer<typeof findingSchema>;

export const resolutionSchema = z.strictObject({
  findingId: z.string().min(1),
  status: z.enum(["open", "fixed"]),
});
export type Resolution = z.infer<typeof resolutionSchema>;

export const guideRows = ["effort", "risk", "focusFiles", "tests"] as const;
export type GuideRow = (typeof guideRows)[number];
export const riskLevels = ["low", "medium", "high"] as const;
export const testCoverage = ["yes", "partly", "no"] as const;
const guideReason = z.string().trim().min(1).max(200);

/** The Status Comment's Reviewer Guide; a row the Run did not ask for is absent. */
export const reviewerGuideSchema = z
  .strictObject({
    effort: z.number().int().min(1).max(5),
    effortReason: guideReason,
    risk: z.enum(riskLevels),
    riskReason: guideReason,
    focusFiles: z.array(z.string().min(1)).min(1).max(3),
    tests: z.enum(testCoverage),
    testsReason: guideReason,
  })
  .partial();
export type ReviewerGuide = z.infer<typeof reviewerGuideSchema>;

export const usageSchema = z.strictObject({
  role: z.enum(modelRoles),
  model: z.string(),
  /** Uncached prompt tokens. */
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
});
export type Usage = z.infer<typeof usageSchema>;

export const stopReasons = [
  "completed",
  "budget_exceeded",
  "cancelled",
  "error",
] as const;
export type StopReason = (typeof stopReasons)[number];

const event = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.strictObject({
    version: z.literal(runProtocolVersion),
    type: z.literal(type),
    ...shape,
  });

export const modelErrorSchema = z.strictObject({
  role: z.enum(modelRoles),
  model: z.string(),
  host: z.string(),
  status: z.number().int().optional(),
});
export type ModelError = z.infer<typeof modelErrorSchema>;

export const engineEventSchema = z.discriminatedUnion("type", [
  event("usage", { usage: usageSchema }),
  event("finding", { finding: findingSchema }),
  event("resolution", { resolution: resolutionSchema }),
  event("reply", { discussionId: z.string().min(1), text: z.string() }),
  event("walkthrough", { text: z.string() }),
  event("walkthrough_failed", { error: z.string() }),
  event("verify_failed", { error: z.string() }),
  event("cohort_incomplete", {
    index: z.number().int().positive(),
    total: z.number().int().positive(),
    reason: z.string(),
  }),
  event("guide", { guide: reviewerGuideSchema }),
  /** The Learnings the agent says it followed. */
  event("learnings_applied", {
    ids: z.array(z.number().int().positive()),
  }),
  /** A rule the agent proposes from a dismissed Finding. */
  event("learning_proposal", { proposal: learningProposalSchema }),
  event("end", {
    stopReason: z.enum(stopReasons),
    message: z.string(),
    /** Set when a model request failed: the hop that answered, and its HTTP status if any. */
    modelError: modelErrorSchema.optional(),
  }),
]);
export type EngineEvent = z.infer<typeof engineEventSchema>;

export const runSnapshotSchema = z.strictObject({
  version: z.literal(1),
  /** Written by the Change Request author: data for the model, never instructions. */
  changeRequest: z.strictObject({
    title: z.string(),
    description: z.string(),
    commits: z
      .array(
        z.strictObject({
          id: z.string().min(1),
          title: z.string(),
          message: z.string(),
          isNew: z.boolean().optional(),
        }),
      )
      .default([]),
  }),
  diff: z.array(
    z.strictObject({
      oldPath: z.string().nullable(),
      newPath: z.string().nullable(),
      patch: z.string(),
    }),
  ),
  threads: z.array(
    z.strictObject({
      discussionId: z.string(),
      findingId: z.string().nullable(),
      resolved: z.boolean(),
      resolvedBy: z.enum(["you", "person"]).optional(),
      /** Where on the diff the Thread was started; unset on a general comment. */
      position: z
        .strictObject({
          path: z.string(),
          line: z.number().int().positive(),
          side: z.enum(sides),
        })
        .optional(),
      notes: z.array(
        z.strictObject({
          author: z.string(),
          body: z.string(),
          /** The Bot User wrote it. */
          you: z.literal(true).optional(),
          /** The note asked for this reply Run. */
          asks: z.literal(true).optional(),
        }),
      ),
    }),
  ),
  /** The earlier Findings the Run judges. */
  openFindings: z.array(
    findingSchema.omit({ suggestion: true }).extend({
      id: z.string(),
      /** A person resolved its thread since the last Review: fixed or dismissed. */
      threadResolved: z.literal(true).optional(),
    }),
  ),
  /** Every file of the whole change, also on an incremental Review, with its added and removed lines. */
  changedFiles: z
    .array(
      z.strictObject({
        path: z.string(),
        added: z.number().int().nonnegative(),
        removed: z.number().int().nonnegative(),
      }),
    )
    .default([]),
  /** Rules from the team the Run follows, by id. */
  learnings: z
    .array(
      z.strictObject({ id: z.number().int().positive(), text: z.string() }),
    )
    .default([]),
  /** Findings people dismissed, from which the Run may propose a Learning. */
  dismissedFindings: z
    .array(
      z.strictObject({
        id: z.string(),
        title: z.string(),
        message: z.string(),
        path: z.string(),
      }),
    )
    .default([]),
  config: z.strictObject({
    language: z.string(),
    reviewerGuide: z.array(z.enum(guideRows)).default([]),
    instructions: z.string().optional(),
    /** Path instructions already filtered to files in this Run's diff. */
    pathInstructions: z
      .array(
        z.strictObject({
          path: z.string().min(1),
          instructions: z.string().min(1),
        }),
      )
      .default([]),
    suggestionMaxLines: z.number().int().nonnegative(),
    verify: z.boolean().default(false),
    disabledChecklists: z.array(z.enum(builtInChecklistNames)).default([]),
    /** Host replacements of whole prompt templates. */
    prompts: z
      .strictObject({
        review: z.string(),
        walkthrough: z.string(),
        reply: z.string(),
      })
      .partial()
      .optional(),
  }),
});
export type RunSnapshot = z.infer<typeof runSnapshotSchema>;
