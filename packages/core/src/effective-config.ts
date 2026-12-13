import type { ConfigLayer } from "./config-layer.ts";
import type { HostConfig } from "./host-config.ts";
import {
  builtInConfig,
  configJsonSchema,
  resolveReviewConfig,
} from "./review-config.ts";

export type LayerSource =
  | { kind: "default" }
  | { kind: "host" }
  | { kind: "group"; path: string }
  | { kind: "project" };

export type SourcedLayer = { source: LayerSource; layer: ConfigLayer };

export type AllowedValues =
  | { kind: "enum"; values: string[] }
  | { kind: "boolean" }
  | { kind: "integer"; min: number }
  | { kind: "text" }
  | { kind: "list" }
  | { kind: "pathInstructions" };

/** How a key combines across layers (docs/config.md, Layers). */
export type MergeRule = "replace" | "append" | "all";

export type EffectiveSetting = {
  key: string;
  description: string;
  allowed: AllowedValues;
  merge: MergeRule;
  value: unknown;
  /** The layer the value comes from; for `all`, the layer that turned it off. */
  source?: LayerSource;
  /** Each layer's share of an appended value, lowest first. */
  parts?: { source: LayerSource; value: unknown }[];
  /** The host key that keeps the value from taking effect. */
  limitedBy?: string;
  overridable: boolean;
};

type Host = Pick<
  HostConfig,
  | "approvalAllowed"
  | "webAllowed"
  | "learningsAllowed"
  | "allowedContextRefs"
  | "commandOverrides"
>;

type Schema = {
  type?: string;
  enum?: string[];
  description?: string;
  minimum?: number;
  exclusiveMinimum?: number;
  properties?: Record<string, Schema>;
  items?: Schema;
};

const appended = new Set([
  "instructions",
  "review.pathInstructions",
  "review.ignoreGlobs",
  "review.checklists.disable",
  "autoReview.ignoreAuthors",
  "autoReview.ignoreLabels",
]);

const mergeRule = (key: string): MergeRule =>
  key === "learnings.enabled"
    ? "all"
    : appended.has(key)
      ? "append"
      : "replace";

function allowedValues(schema: Schema): AllowedValues {
  if (schema.enum) return { kind: "enum", values: schema.enum };
  if (schema.type === "boolean") return { kind: "boolean" };
  if (schema.type === "integer")
    return {
      kind: "integer",
      min: schema.minimum ?? (schema.exclusiveMinimum ?? -1) + 1,
    };
  if (schema.type === "array")
    return schema.items?.type === "object"
      ? { kind: "pathInstructions" }
      : { kind: "list" };
  return { kind: "text" };
}

/** Every leaf key of the layer schema with its description, in schema order. */
function layerKeys(schema: Schema, prefix = ""): [string, Schema][] {
  return Object.entries(schema.properties ?? {}).flatMap(([name, child]) => {
    const key = prefix + name;
    return child.type === "object" && child.properties
      ? layerKeys(child, `${key}.`)
      : [[key, child] as [string, Schema]];
  });
}

const valueAt = (from: unknown, key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (value, part) =>
        value === null || typeof value !== "object"
          ? undefined
          : (value as Record<string, unknown>)[part],
      from,
    );

const isSet = (value: unknown) =>
  value !== undefined &&
  value !== "" &&
  !(Array.isArray(value) && value.length === 0);

function limitedBy(key: string, value: unknown, host: Host) {
  if (value === true && key === "approval.enabled" && !host.approvalAllowed)
    return "approvalAllowed";
  if (value === true && key === "web.enabled" && !host.webAllowed)
    return "webAllowed";
  if (value === true && key === "learnings.enabled" && !host.learningsAllowed)
    return "learningsAllowed";
  if (key === "context.ref" && value !== "target") {
    const kind = value === "head" ? "head" : "branch";
    if (!host.allowedContextRefs.includes(kind)) return "allowedContextRefs";
  }
  return undefined;
}

/**
 * The effective value of every layer key over the given layers, lowest first
 * after the built-in defaults, and where each comes from. Merges with the
 * same code a Run uses, so the two cannot disagree.
 */
export function effectiveSettings(
  layers: SourcedLayer[],
  host: Host,
): EffectiveSetting[] {
  const { config } = resolveReviewConfig(layers.map((l) => l.layer));
  const all: SourcedLayer[] = [
    { source: { kind: "default" }, layer: builtInConfig },
    ...layers,
  ];
  return layerKeys(configJsonSchema() as Schema).map(([key, schema]) => {
    const value = valueAt(config, key);
    const setting: EffectiveSetting = {
      key,
      description: schema.description ?? "",
      allowed: allowedValues(schema),
      merge: mergeRule(key),
      value,
      overridable: (host.commandOverrides as readonly string[]).includes(key),
    };
    const setters = all.filter((l) => isSet(valueAt(l.layer, key)));
    if (setting.merge === "append")
      setting.parts = setters.map((l) => ({
        source: l.source,
        value: valueAt(l.layer, key),
      }));
    else if (setting.merge === "all")
      setting.source = (
        setters.find((l) => valueAt(l.layer, key) === false) ?? setters.at(-1)
      )?.source;
    else setting.source = setters.at(-1)?.source;
    const limit = limitedBy(key, value, host);
    if (limit) setting.limitedBy = limit;
    return setting;
  });
}
