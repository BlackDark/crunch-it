import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type ConfigLayer,
  commandOverrideLayer,
  effectiveWebTools,
  enabledGuideRows,
  type HostConfig,
  hostLayer,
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
  context: ForgeContext,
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

const trimSlash = (url: string) => url.replace(/\/$/, "");

function groupEntry(host: RunConfigHost, context: ForgeContext) {
  const forge = host.forges.find(
    (f) => trimSlash(f.baseUrl) === trimSlash(context.baseUrl),
  );
  const namespace = dirname(context.projectPath);
  const entry = forge?.groups
    .filter(
      (g) =>
        namespace === g.group ||
        (g.includeSubgroups && namespace.startsWith(`${g.group}/`)),
    )
    .sort((a, b) => b.group.length - a.group.length)[0];
  return forge && entry ? { forge, entry, namespace } : undefined;
}

function groupsUpTo(namespace: string, top: string) {
  const groups = [namespace];
  while (groups.at(-1) !== top) groups.push(dirname(groups.at(-1) as string));
  return groups;
}

/** The nearest `crunch-it-settings` Project up to the allow-list entry. */
async function groupLayer(
  deps: RunConfigDeps,
  context: ForgeContext,
): Promise<Result<ReadLayer>> {
  const found = groupEntry(deps.host, context);
  if (!found) return { ok: true, value: noLayer };
  const { forge, entry, namespace } = found;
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
  for (const group of groupsUpTo(namespace, entry.group)) {
    const path = `${group}/${settingsProjectName}`;
    const project = await client.project(path);
    if (!project.ok && project.status === 404) continue;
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
  return { ok: true, value: noLayer };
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
  const group = await groupLayer(deps, context);
  if (!group.ok) return group;
  const project = await readLayer(
    "project file",
    context.forge.fileRaw(context.projectId, configFileName, ref.value.name),
  );
  if (!project.ok) return project;
  const prompts = await hostPrompts(deps.host.prompts);
  if (!prompts.ok) return prompts;
  const command = commandOverrideLayer(overridableKeys, overrides);
  const { config, hash } = resolveReviewConfig([
    hostLayer(deps.host),
    group.value.layer ?? {},
    project.value.layer ?? {},
    command.ok ? command.value : {},
  ]);
  const choice = contextChoice(deps.host, config, mergeRequest, ref.value);
  return {
    ok: true,
    value: {
      config,
      hash,
      notices: [
        ...group.value.notices,
        ...project.value.notices,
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

export function snapshotConfig(run: RunConfig): RunSnapshot["config"] {
  const { config } = run;
  const instructions = [
    config.instructions,
    ...config.review.pathInstructions.map(
      (p) => `For files matching \`${p.path}\`: ${p.instructions}`,
    ),
  ]
    .filter((text) => text !== "")
    .join("\n\n");
  return {
    language: config.language,
    reviewerGuide: enabledGuideRows(config),
    suggestionMaxLines: config.review.suggestionMaxLines,
    ...(instructions ? { instructions } : {}),
    ...(Object.keys(run.prompts).length > 0 ? { prompts: run.prompts } : {}),
  };
}
