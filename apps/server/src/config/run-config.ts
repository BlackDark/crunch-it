import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type ConfigLayer,
  commandOverrideLayer,
  effectiveWebTools,
  enabledGuideRows,
  findForge,
  type HostConfig,
  hostLayer,
  matchingPathInstructions,
  overridableKeys,
  type ReadLayer,
  type Result,
  type ReviewConfig,
  type RunSnapshot,
  readConfigLayer,
  resolveReviewConfig,
} from "@crunch-it/core";
import {
  type GitlabMergeRequest,
  type GitlabResult,
  gitlabClient,
} from "../forge/gitlab.ts";
import type { ForgeAccess, ForgeContext } from "../publishing/forge-context.ts";
import type { ContextRef } from "../repo-cache/repo-cache.ts";

export type RunConfigHost = ConfigLayer &
  Pick<
    HostConfig,
    | "forges"
    | "allowedContextRefs"
    | "prompts"
    | "webAllowed"
    | "webTools"
    | "approvalAllowed"
    | "budgets"
    | "learningsAllowed"
    | "learningCaps"
  >;

type Prompts = NonNullable<RunSnapshot["config"]["prompts"]>;

export type RunConfig = {
  config: ReviewConfig;
  hash: string;
  notices: string[];
  contextRef: ContextRef;
  /** ADR 0003: the Run may neither approve nor request changes. */
  commentOnly: boolean;
  prompts: Prompts;
  /** Web tools the Run may call. */
  webTools: string[];
};

/** What reading the layers needs of a Project on its Forge. */
export type ConfigSource = Pick<
  ForgeContext,
  "forge" | "projectId" | "baseUrl" | "projectPath" | "defaultBranch"
>;

export type RunConfigDeps = {
  host: RunConfigHost;
  access: ForgeAccess;
  signal: AbortSignal;
};

const settingsProjectName = "crunch-it-settings";
const configFileName = ".crunch-it.yml";
const noLayer: ReadLayer = { layer: undefined, notices: [] };

async function readLayer(
  source: string,
  read: Promise<GitlabResult<string>>,
): Promise<Result<ReadLayer>> {
  const file = await read;
  if (file.ok) return { ok: true, value: readConfigLayer(source, file.value) };
  if (file.status === 404) return { ok: true, value: noLayer };
  return { ok: false, error: `reading the ${source}: ${file.error}` };
}

type ConfigRef = { name: string; fallback: boolean };

/** ADR 0003, from GitLab's evaluated branch record, never by name. */
async function configRef(
  context: ConfigSource,
  targetBranch: string,
): Promise<Result<ConfigRef>> {
  const read = await context.forge.branch(context.projectId, targetBranch);
  if (!read.ok)
    return {
      ok: false,
      error: `reading branch ${targetBranch}: ${read.error}`,
    };
  if (read.value.protected || read.value.default)
    return { ok: true, value: { name: targetBranch, fallback: false } };
  if (context.defaultBranch === null)
    return { ok: false, error: "the project has no default branch" };
  return { ok: true, value: { name: context.defaultBranch, fallback: true } };
}

type GroupEntry = RunConfigHost["forges"][number]["groups"][number];

/** GitLab ignores the case of paths, so the host config may spell a group differently. */
const sameGroup = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const contains = (entry: GroupEntry, group: string) =>
  sameGroup(group, entry.group) ||
  (entry.includeSubgroups &&
    group.toLowerCase().startsWith(`${entry.group.toLowerCase()}/`));

type GroupLevel = { group: string; entry: GroupEntry };

/**
 * The groups from the outermost allow-list entry that contains the Project
 * down to its own group, each with the nearest entry that contains it.
 */
function groupLevels(host: RunConfigHost, context: ConfigSource) {
  const forge = findForge(host.forges, context.baseUrl);
  if (!forge) return undefined;
  const nearest = (group: string) =>
    forge.groups
      .filter((entry) => contains(entry, group))
      .sort((a, b) => b.group.length - a.group.length)[0];
  const namespace = dirname(context.projectPath);
  const outermost = forge.groups
    .filter((entry) => contains(entry, namespace))
    .sort((a, b) => a.group.length - b.group.length)[0];
  if (!outermost) return undefined;
  const groups = [namespace];
  while (!sameGroup(groups[0] as string, outermost.group))
    groups.unshift(dirname(groups[0] as string));
  const levels: GroupLevel[] = groups.map((group) => ({
    group,
    entry: nearest(group) ?? outermost,
  }));
  return { forge, levels };
}

/** One group's `crunch-it-settings` Project; absent or empty ones add nothing. */
async function readGroupLevel(
  deps: RunConfigDeps,
  context: ConfigSource,
  forge: RunConfigHost["forges"][number],
  level: GroupLevel,
): Promise<Result<ReadLayer>> {
  const { entry } = level;
  const tokenEnv =
    forge.credentials[entry.discoveryCredential ?? entry.credential]?.tokenEnv;
  const token = tokenEnv === undefined ? undefined : deps.access.env[tokenEnv];
  if (token === undefined)
    return {
      ok: false,
      error: `environment variable ${tokenEnv} is not set`,
    };
  const client = gitlabClient(context.baseUrl, token, {
    signal: deps.signal,
    fetch: deps.access.fetch,
  });
  const path = `${level.group}/${settingsProjectName}`;
  const project = await client.project(path);
  if (!project.ok && project.status === 404)
    return { ok: true, value: noLayer };
  if (!project.ok)
    return { ok: false, error: `reading ${path}: ${project.error}` };
  if (project.value.default_branch === null)
    return { ok: true, value: noLayer };
  return readLayer(
    `group settings file in ${path}`,
    client.fileRaw(
      project.value.id,
      configFileName,
      project.value.default_branch,
    ),
  );
}

/**
 * Every `crunch-it-settings` Project from the outermost allow-list entry down
 * to the Project's group, top first (ADR 0005).
 */
async function groupLayers(
  deps: RunConfigDeps,
  context: ConfigSource,
): Promise<Result<GroupLayer[]>> {
  const found = groupLevels(deps.host, context);
  if (!found) return { ok: true, value: [] };
  const layers: GroupLayer[] = [];
  for (const level of found.levels) {
    const read = await readGroupLevel(deps, context, found.forge, level);
    if (!read.ok) return read;
    layers.push({ group: level.group, ...read.value });
  }
  return { ok: true, value: layers };
}

export type GroupLayer = ReadLayer & { group: string };
export type ReadLayers = { groups: GroupLayer[]; project: ReadLayer };

/**
 * The group settings files, top group first, and the project file read from
 * `branch`; `null` reads no project file. Any failed read but a 404 fails.
 */
export async function readLayers(
  deps: RunConfigDeps,
  context: ConfigSource,
  branch: string | null,
): Promise<Result<ReadLayers>> {
  const groups = await groupLayers(deps, context);
  if (!groups.ok) return groups;
  if (branch === null)
    return { ok: true, value: { groups: groups.value, project: noLayer } };
  const project = await readLayer(
    "project file",
    context.forge.fileRaw(context.projectId, configFileName, branch),
  );
  if (!project.ok) return project;
  return { ok: true, value: { groups: groups.value, project: project.value } };
}

async function hostPrompts(paths: RunConfigHost["prompts"]) {
  const prompts: Prompts = {};
  for (const [name, path] of Object.entries(paths)) {
    try {
      prompts[name as keyof Prompts] = await readFile(path, "utf8");
    } catch (error) {
      return {
        ok: false as const,
        error: `reading the ${name} prompt: ${(error as Error).message}`,
      };
    }
  }
  return { ok: true as const, value: prompts };
}

type ContextChoice = {
  contextRef: ContextRef;
  commentOnly: boolean;
  notice?: string;
};

function contextChoice(
  host: RunConfigHost,
  config: ReviewConfig,
  mergeRequest: GitlabMergeRequest,
  ref: ConfigRef,
): ContextChoice {
  const fromConfigRef: ContextChoice = {
    contextRef: { kind: "branch", name: ref.name },
    commentOnly: ref.fallback,
    notice: ref.fallback
      ? `The target branch is neither protected nor the default branch, so the config, \`AGENTS.md\` and skills come from \`${ref.name}\` and this Review only comments.`
      : undefined,
  };
  const requested = config.context.ref;
  if (requested === "target") return fromConfigRef;
  const notice = (text: string) => ({
    ...fromConfigRef,
    notice: [fromConfigRef.notice, text].filter(Boolean).join(" "),
  });
  if (mergeRequest.source_project_id !== mergeRequest.target_project_id)
    return notice(
      `\`context.ref: ${requested}\` is ignored on a Change Request from a fork.`,
    );
  const kind = requested === "head" ? "head" : "branch";
  if (!host.allowedContextRefs.includes(kind))
    return notice(
      `The host does not permit \`context.ref: ${requested}\`, so it is ignored.`,
    );
  if (kind === "head")
    return {
      contextRef: { kind: "head" },
      commentOnly: true,
      notice:
        "`AGENTS.md` and skills come from the merge request head, so this Review only comments.",
    };
  const commentOnly = ref.fallback || requested !== ref.name;
  return {
    contextRef: { kind: "branch", name: requested },
    commentOnly,
    notice: commentOnly
      ? `\`AGENTS.md\` and skills come from \`${requested}\`, so this Review only comments.`
      : undefined,
  };
}

/**
 * Resolves the effective config of a Run (docs/config.md) and its Context Ref
 * (ADR 0003). A failed Forge read fails the Run; only a 404 means a file is
 * absent.
 */
export async function resolveRunConfig(
  deps: RunConfigDeps,
  context: ForgeContext,
  mergeRequest: GitlabMergeRequest,
  overrides: Record<string, string> = {},
): Promise<Result<RunConfig>> {
  const ref = await configRef(context, mergeRequest.target_branch);
  if (!ref.ok) return ref;
  const layers = await readLayers(deps, context, ref.value.name);
  if (!layers.ok) return layers;
  const { groups, project } = layers.value;
  const prompts = await hostPrompts(deps.host.prompts);
  if (!prompts.ok) return prompts;
  const command = commandOverrideLayer(overridableKeys, overrides);
  const { config, hash } = resolveReviewConfig([
    hostLayer(deps.host),
    ...groups.map((group) => group.layer ?? {}),
    project.layer ?? {},
    command.ok ? command.value : {},
  ]);
  const choice = contextChoice(deps.host, config, mergeRequest, ref.value);
  return {
    ok: true,
    value: {
      config,
      hash,
      notices: [
        ...groups.flatMap((group) => group.notices),
        ...project.notices,
        ...(command.ok
          ? []
          : [`The command's overrides are ignored: ${command.error}.`]),
        ...(choice.notice ? [choice.notice] : []),
      ],
      contextRef: choice.contextRef,
      commentOnly: choice.commentOnly,
      prompts: prompts.value,
      webTools: effectiveWebTools(config, deps.host),
    },
  };
}

export function snapshotConfig(
  run: RunConfig,
  touchedPaths: readonly string[],
): RunSnapshot["config"] {
  const { config } = run;
  const pathInstructions = matchingPathInstructions(config, touchedPaths);
  return {
    language: config.language,
    reviewerGuide: enabledGuideRows(config),
    suggestionMaxLines: config.review.suggestionMaxLines,
    verify: config.review.verify,
    disabledChecklists: config.review.checklists.disable,
    pathInstructions,
    ...(config.instructions ? { instructions: config.instructions } : {}),
    ...(Object.keys(run.prompts).length > 0 ? { prompts: run.prompts } : {}),
  };
}
