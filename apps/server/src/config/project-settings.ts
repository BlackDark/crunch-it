import {
  type EffectiveSetting,
  effectiveSettings,
  type HostConfig,
  hostLayer,
  type LayerSource,
  type Result,
  type SourcedLayer,
  trimSlashes,
} from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { gitlabClient } from "../forge/gitlab.ts";
import type { ForgeAccess } from "../publishing/forge-context.ts";
import {
  type ConfigSource,
  type ReadLayers,
  type RunConfigHost,
  readLayers,
} from "./run-config.ts";

export type SettingsHost = RunConfigHost &
  Pick<HostConfig, "commandOverrides" | "models">;

export type SettingsDeps = {
  host: SettingsHost;
  access: ForgeAccess;
  signal: AbortSignal;
};

/** A settings file on the Forge, where its layer is changed. */
export type SettingsFile = { source: LayerSource; url: string; found: boolean };

export type ProjectSettings = {
  /** The branch the project file is read from; `null` without a default branch. */
  branch: string | null;
  settings: EffectiveSetting[];
  notices: string[];
  files: SettingsFile[];
  /** Model names by role; `null` without `models` in the host config. */
  models: { role: string; model: string }[] | null;
  /** The prompts the host replaces, by name. */
  prompts: string[];
};

const found = (read: ReadLayers["project"]) =>
  read.layer !== undefined || read.notices.length > 0;

function settingsFiles(
  context: ConfigSource,
  branch: string | null,
  layers: ReadLayers,
): SettingsFile[] {
  const base = trimSlashes(context.baseUrl);
  return [
    ...layers.groups.map((group) => ({
      source: { kind: "group" as const, path: group.group },
      url: `${base}/${group.group}/crunch-it-settings`,
      found: found(group),
    })),
    ...(branch === null
      ? []
      : [
          {
            source: { kind: "project" as const },
            url: `${base}/${context.projectPath}/-/blob/${branch}/.crunch-it.yml`,
            found: found(layers.project),
          },
        ]),
  ];
}

/**
 * The settings a Run on the default branch would resolve, with the layer each
 * value comes from (issue #88). Command overrides belong to one Run and are
 * left out; nothing here names an endpoint, a secret or a host path.
 */
export async function settingsOf(
  deps: SettingsDeps,
  context: ConfigSource,
): Promise<Result<ProjectSettings>> {
  const branch = context.defaultBranch;
  const read = await readLayers(deps, context, branch);
  if (!read.ok) return read;
  const { groups, project } = read.value;
  const layers: SourcedLayer[] = [
    { source: { kind: "host" }, layer: hostLayer(deps.host) },
    ...groups.map((group) => ({
      source: { kind: "group" as const, path: group.group },
      layer: group.layer ?? {},
    })),
    { source: { kind: "project" }, layer: project.layer ?? {} },
  ];
  const { models } = deps.host;
  return {
    ok: true,
    value: {
      branch,
      settings: effectiveSettings(layers, deps.host),
      notices: [
        ...groups.flatMap((group) => group.notices),
        ...project.notices,
      ],
      files: settingsFiles(context, branch, read.value),
      models: models
        ? Object.entries(models).flatMap(([role, model]) =>
            model ? [{ role, model: model.model }] : [],
          )
        : null,
      prompts: Object.keys(deps.host.prompts),
    },
  };
}

type ProjectRow = {
  externalId: string;
  path: string;
  defaultBranch: string | null;
  secretRef: string;
  baseUrl: string;
};

/** {@link settingsOf} for a Project row, read with the Project's credential. */
export async function projectSettings(
  sql: Sql,
  deps: SettingsDeps,
  projectRowId: number,
): Promise<Result<ProjectSettings>> {
  const [row] = await sql<ProjectRow[]>`
    select p.external_id as "externalId", p.path, p.default_branch as "defaultBranch",
           c.secret_ref as "secretRef", fi.base_url as "baseUrl"
    from project p
    join forge_credential c on c.id = p.credential_id
    join forge_instance fi on fi.id = p.forge_instance_id
    where p.id = ${projectRowId}`;
  if (!row) return { ok: false, error: `project ${projectRowId} not found` };
  const token = deps.access.env[row.secretRef];
  if (token === undefined)
    return {
      ok: false,
      error: `environment variable ${row.secretRef} is not set`,
    };
  return settingsOf(deps, {
    forge: gitlabClient(row.baseUrl, token, {
      signal: deps.signal,
      fetch: deps.access.fetch,
    }),
    projectId: Number(row.externalId),
    baseUrl: row.baseUrl,
    projectPath: row.path,
    defaultBranch: row.defaultBranch,
  });
}
