import { createHash } from "node:crypto";
import { basename } from "node:path";
import { minimatch } from "minimatch";
import { parse } from "yaml";
import type { z } from "zod";
import {
  type ConfigLayer,
  configLayerSchema,
  configLayerShape,
} from "./config-layer.ts";
import { type HostConfig, hostConfigSchema } from "./host-config.ts";
import type { Result } from "./result.ts";
import {
  type BuiltInChecklistName,
  type Finding,
  type GuideRow,
  guideRows,
  type Severity,
  severities,
} from "./run-protocol.ts";

export type ReviewConfig = {
  language: string;
  instructions: string;
  review: {
    minSeverity: Severity;
    requestChangesAt: Severity;
    maxFindings: number;
    suggestionMaxLines: number;
    ignoreGlobs: string[];
    pathInstructions: { path: string; instructions: string }[];
    verify: boolean;
    checklists: { disable: BuiltInChecklistName[] };
  };
  autoReview: { ignoreAuthors: string[]; ignoreLabels: string[] };
  context: { ref: string };
  web: { enabled: boolean };
  approval: { enabled: boolean };
  statusComment: { reviewerGuide: Record<GuideRow, boolean> };
  labels: { effort: boolean };
  learnings: { enabled: boolean };
};

export const defaultIgnoreGlobs = [
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Cargo.lock",
  "Gemfile.lock",
  "composer.lock",
  "poetry.lock",
  "uv.lock",
  "go.sum",
  "*.min.js",
  "*.min.css",
  "*.map",
];

/** The built-in defaults, the lowest layer. */
export const builtInConfig: ReviewConfig = {
  language: "English",
  instructions: "",
  review: {
    minSeverity: "nit",
    requestChangesAt: "high",
    maxFindings: 20,
    suggestionMaxLines: 10,
    ignoreGlobs: defaultIgnoreGlobs,
    pathInstructions: [],
    verify: false,
    checklists: { disable: [] },
  },
  autoReview: { ignoreAuthors: [], ignoreLabels: ["no-review"] },
  context: { ref: "target" },
  web: { enabled: false },
  approval: { enabled: false },
  statusComment: {
    reviewerGuide: { effort: true, risk: true, focusFiles: true, tests: true },
  },
  labels: { effort: false },
  learnings: { enabled: true },
};

const layerKeys = Object.keys(configLayerShape);
const hostOnlyKeys = Object.keys(hostConfigSchema.shape).filter(
  (key) => key !== "command" && !layerKeys.includes(key),
);

const union = <T>(a: readonly T[], b: readonly T[] = []): T[] => [
  ...new Set([...a, ...b]),
];

function apply(config: ReviewConfig, layer: ConfigLayer): ReviewConfig {
  const { review = {}, autoReview = {} } = layer;
  return {
    language: layer.language ?? config.language,
    instructions: [config.instructions, layer.instructions ?? ""]
      .filter((text) => text.trim() !== "")
      .join("\n\n"),
    review: {
      minSeverity: review.minSeverity ?? config.review.minSeverity,
      requestChangesAt:
        review.requestChangesAt ?? config.review.requestChangesAt,
      maxFindings: review.maxFindings ?? config.review.maxFindings,
      suggestionMaxLines:
        review.suggestionMaxLines ?? config.review.suggestionMaxLines,
      ignoreGlobs: union(config.review.ignoreGlobs, review.ignoreGlobs),
      pathInstructions: [
        ...config.review.pathInstructions,
        ...(review.pathInstructions ?? []),
      ],
      verify: review.verify ?? config.review.verify,
      checklists: {
        disable: union(
          config.review.checklists.disable,
          review.checklists?.disable,
        ),
      },
    },
    autoReview: {
      ignoreAuthors: union(
        config.autoReview.ignoreAuthors,
        autoReview.ignoreAuthors,
      ),
      ignoreLabels: union(
        config.autoReview.ignoreLabels,
        autoReview.ignoreLabels,
      ),
    },
    context: { ref: layer.context?.ref ?? config.context.ref },
    web: { enabled: layer.web?.enabled ?? config.web.enabled },
    approval: {
      enabled: layer.approval?.enabled ?? config.approval.enabled,
    },
    statusComment: { reviewerGuide: guideRowsOver(config, layer) },
    labels: { effort: layer.labels?.effort ?? config.labels.effort },
    learnings: {
      enabled: config.learnings.enabled && (layer.learnings?.enabled ?? true),
    },
  };
}

/** The Reviewer Guide rows the config turns on, in display order. */
export function enabledGuideRows(config: ReviewConfig): GuideRow[] {
  return guideRows.filter((row) => config.statusComment.reviewerGuide[row]);
}

function guideRowsOver(config: ReviewConfig, layer: ConfigLayer) {
  const below = config.statusComment.reviewerGuide;
  const rows = layer.statusComment?.reviewerGuide ?? {};
  return {
    effort: rows.effort ?? below.effort,
    risk: rows.risk ?? below.risk,
    focusFiles: rows.focusFiles ?? below.focusFiles,
    tests: rows.tests ?? below.tests,
  };
}

/** Applies the layers lowest first over the built-in defaults. */
export function resolveReviewConfig(layers: ConfigLayer[]) {
  const config = layers.reduce(apply, builtInConfig);
  const hash = createHash("sha256")
    .update(JSON.stringify(config))
    .digest("hex");
  return { config, hash };
}

/** The review keys of the host config, without its host-only keys. */
export function hostLayer(host: ConfigLayer): ConfigLayer {
  return Object.fromEntries(
    layerKeys
      .filter((key) => host[key as keyof ConfigLayer] !== undefined)
      .map((key) => [key, host[key as keyof ConfigLayer]]),
  );
}

type KeySchema = {
  type?: string;
  enum?: string[];
  minimum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  properties?: Record<string, KeySchema>;
};

/** The schema of one key of a layer, such as `review.maxFindings`. */
function keySchema(path: PropertyKey[]) {
  let schema: KeySchema | undefined = configJsonSchema() as KeySchema;
  for (const part of path)
    schema = typeof part === "string" ? schema?.properties?.[part] : undefined;
  return schema;
}

/** What a key accepts, in the words the web app's settings use for it. */
function accepted(schema: KeySchema) {
  if (schema.enum) return `must be one of ${schema.enum.join(", ")}`;
  if (schema.type === "integer")
    return `must be a whole number from ${schema.minimum ?? (schema.exclusiveMinimum ?? -1) + 1}`;
  if (schema.type === "boolean") return "must be true or false";
  if (schema.type === "string")
    return schema.minLength ? "must be non-empty text" : "must be text";
  if (schema.type === "array") return "must be a list";
  return undefined;
}

/** One problem, naming the key; a key's own limits rather than Zod's. */
function describeIssue(issue: z.core.$ZodIssue) {
  if (issue.code === "unrecognized_keys")
    return issue.keys
      .map((key) => `\`${[...issue.path, key].join(".")}\` is not a setting`)
      .join("; ");
  const key = `\`${issue.path.join(".") || "(root)"}\``;
  // A custom check's message already says what the key must be.
  if (issue.code === "custom") return `${key} ${issue.message}`;
  const schema = keySchema(issue.path);
  const words = schema && accepted(schema);
  return words ? `${key} ${words}` : `${key}: ${issue.message}`;
}

function describeIssues(error: z.ZodError) {
  return error.issues.map(describeIssue).join("; ");
}

export type ReadLayer = { layer: ConfigLayer | undefined; notices: string[] };

/**
 * Parses one `.crunch-it.yml` below the host. Host-only keys are dropped with
 * a notice; any other problem ignores the whole file, and the other layers
 * still apply.
 */
export function readConfigLayer(source: string, text: string): ReadLayer {
  const invalid = (reason: string) => ({
    layer: undefined,
    notices: [`The ${source} is invalid (${reason}), so it is ignored.`],
  });
  let content: unknown;
  try {
    content = parse(text);
  } catch (error) {
    return invalid((error as Error).message.split("\n")[0] ?? "YAML error");
  }
  if (content === null || content === undefined)
    return { layer: {}, notices: [] };
  if (typeof content !== "object" || Array.isArray(content))
    return invalid("not a YAML mapping");
  const entries = Object.entries(content);
  const notices = entries
    .filter(([key]) => hostOnlyKeys.includes(key))
    .map(
      ([key]) =>
        `The ${source} sets the host-only key \`${key}\`, which is ignored.`,
    );
  const parsed = configLayerSchema.safeParse(
    Object.fromEntries(entries.filter(([key]) => !hostOnlyKeys.includes(key))),
  );
  if (!parsed.success) return invalid(describeIssues(parsed.error));
  return { layer: parsed.data, notices };
}

// The options of Node's `path.matchesGlob`, which Bun's version does not follow: it lets `*` match dotfiles.
const globOptions = { nonegate: true, nocomment: true, optimizationLevel: 2 };

export const matchesReviewGlob = (path: string, glob: string) =>
  minimatch(glob.includes("/") ? path : basename(path), glob, globOptions);

export function isIgnoredPath(config: ReviewConfig, path: string) {
  return config.review.ignoreGlobs.some((glob) =>
    matchesReviewGlob(path, glob),
  );
}

/** Path instructions whose glob matches at least one path in `paths`. */
export function matchingPathInstructions(
  config: ReviewConfig,
  paths: readonly string[],
) {
  return config.review.pathInstructions.filter((entry) =>
    paths.some((path) => matchesReviewGlob(path, entry.path)),
  );
}

export type AutoReviewSkip = "ignored_author" | "ignored_label";

export function skipsAutomaticRun(
  config: ReviewConfig,
  changeRequest: { author: string | null; labels: string[] },
): AutoReviewSkip | undefined {
  if (
    changeRequest.author !== null &&
    config.autoReview.ignoreAuthors.includes(changeRequest.author)
  )
    return "ignored_author";
  if (
    changeRequest.labels.some((l) => config.autoReview.ignoreLabels.includes(l))
  )
    return "ignored_label";
  return undefined;
}

let cachedJsonSchema:
  | ReturnType<typeof configLayerSchema.toJSONSchema>
  | undefined;

export function configJsonSchema() {
  cachedJsonSchema ??= configLayerSchema.toJSONSchema({
    target: "draft-2020-12",
  });
  return cachedJsonSchema;
}

const rank = (severity: Finding["severity"]) => severities.indexOf(severity);

/** The Findings a Review publishes, highest severity first. */
export function selectFindings<T extends Pick<Finding, "severity" | "path">>(
  config: ReviewConfig,
  findings: T[],
): T[] {
  const floor = rank(config.review.minSeverity);
  return findings
    .filter((f) => rank(f.severity) <= floor && !isIgnoredPath(config, f.path))
    .sort((a, b) => rank(a.severity) - rank(b.severity))
    .slice(0, config.review.maxFindings);
}

/** The web tools a Run may call: none unless the config enables web and the host allows it. */
export function effectiveWebTools(
  config: ReviewConfig,
  host: Pick<HostConfig, "webAllowed" | "webTools">,
): string[] {
  return config.web.enabled && host.webAllowed ? host.webTools : [];
}

/** Approval needs the project's opt-in and the host's permission. */
export function approvalEnabled(
  config: ReviewConfig,
  host: Pick<HostConfig, "approvalAllowed">,
): boolean {
  return config.approval.enabled && host.approvalAllowed;
}

/** Learnings need the host's permission and every layer's consent. */
export function learningsEnabled(
  config: ReviewConfig,
  host: Pick<HostConfig, "learningsAllowed">,
): boolean {
  return config.learnings.enabled && host.learningsAllowed;
}

/**
 * The per-command layer from `key=value` pairs, limited to the keys the host
 * marks overridable and checked against the config schema.
 */
export function commandOverrideLayer(
  allowed: readonly string[],
  pairs: Record<string, string>,
): Result<ConfigLayer> {
  const layer: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(pairs)) {
    if (!allowed.includes(key))
      return {
        ok: false,
        error: `\`${key}\` cannot be overridden by a command`,
      };
    const [head = key, leaf] = key.split(".");
    let value: unknown;
    try {
      value = parse(raw);
    } catch (error) {
      return {
        ok: false,
        error: `\`${key}\` has an invalid value: ${(error as Error).message}`,
      };
    }
    if (leaf === undefined) layer[head] = value;
    else
      layer[head] = {
        ...(layer[head] as Record<string, unknown>),
        [leaf]: value,
      };
  }
  const parsed = configLayerSchema.safeParse(layer);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: describeIssues(parsed.error) };
}
