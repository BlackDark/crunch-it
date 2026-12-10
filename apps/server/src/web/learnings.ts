import { type HostConfig, maxLearningLength } from "@crunch-it/core";
import { z } from "zod";
import type { Sql } from "../db/client.ts";
import {
  acceptLearning,
  addLearning,
  type EditRefusal,
  editLearning,
  forgetLearning,
  type LearningOwner,
  learningsOf,
  promoteLearning,
  resetProject,
  restoreReset,
  setLearningState,
} from "../learnings/learning-store.ts";
import {
  changeRequestUrl,
  type ForgeAccess,
} from "../publishing/forge-context.ts";
import {
  editLevel,
  groupRoles,
  groupsAbove,
  liveGroupRole,
  liveRole,
  type Viewer,
  type VisibleProject,
} from "./access.ts";

export const learningActions = ["accept", "disable", "enable"] as const;
export type LearningAction = (typeof learningActions)[number];

/** A rule as the app sends it: the same limits as the `learn` command. */
export const ruleText = z
  .string()
  .trim()
  .min(1, "A rule cannot be empty.")
  .refine((text) => !text.includes("\u0000"), "A rule cannot contain NUL.")
  .max(
    maxLearningLength,
    `A rule has at most ${maxLearningLength} characters.`,
  );

export type NewWebLearning =
  | { scope: "project"; projectId: number; text: string }
  | { scope: "group"; groupPath: string; text: string };

type Deps = {
  sql: Sql;
  host: Pick<HostConfig, "forges" | "learningCaps">;
  forge: ForgeAccess;
};

const refusalMessage = (refusal: EditRefusal) => {
  if (refusal.kind === "unknown") return "This Learning does not exist.";
  if (refusal.kind === "not_pending" || refusal.kind === "wrong_state")
    return `This Learning is ${refusal.state}.`;
  if (refusal.kind === "not_above")
    return `${refusal.groupPath} is not a group above this Learning's Project.`;
  const what =
    refusal.cap === "pending"
      ? "pending Learnings"
      : refusal.cap === "active"
        ? "active Learnings"
        : "bytes of active Learnings";
  return `The Project reached its cap of ${refusal.limit} ${what}.`;
};

const refused = <S extends 403 | 404 | 409 | 503>(status: S, error: string) =>
  ({ ok: false, status, error }) as const;
const done = { ok: true } as const;

const unknown = () => refused(404, "This Learning does not exist.");
const noAnswer = () => refused(503, "The Forge did not answer; try again.");
const needsMaintainer = (owner: string) =>
  refused(403, `Changing Learnings of ${owner} needs the Maintainer role.`);

/** The groups above the viewer's Projects, with whether they may change their Learnings. */
export async function viewerGroups(
  deps: Deps,
  viewer: Viewer,
  projects: VisibleProject[],
) {
  const paths = groupsAbove(projects);
  const roles = await groupRoles(deps, viewer, paths);
  return paths.map((path) => ({
    path,
    canEdit: (roles.get(path) ?? 0) >= editLevel,
  }));
}

/** The Learnings of the viewer's Projects, with what the viewer may do. */
export async function viewerLearnings(
  deps: Deps,
  viewer: Viewer,
  projects: VisibleProject[],
) {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const paths = new Set(projects.map((p) => p.path));
  const learnings = await learningsOf(
    deps.sql,
    viewer.forgeInstanceId,
    projects,
  );
  const groups = await groupRoles(
    deps,
    viewer,
    learnings.flatMap((l) => (l.groupPath === null ? [] : [l.groupPath])),
  );
  return learnings.map((learning) => {
    const project =
      learning.projectId === null ? undefined : byId.get(learning.projectId);
    const { origin } = learning;
    const level =
      learning.groupPath === null
        ? (project?.accessLevel ?? 0)
        : (groups.get(learning.groupPath) ?? 0);
    return {
      ...learning,
      // Only Projects the viewer sees get a link; a group Learning may come
      // from a Project they cannot open.
      origin:
        origin && paths.has(origin.projectPath)
          ? {
              changeRequestIid: origin.changeRequestIid,
              changeRequestUrl: changeRequestUrl(
                viewer.baseUrl,
                origin.projectPath,
                origin.changeRequestIid,
              ),
              finding: origin.finding,
            }
          : null,
      project: project ? { id: project.id, path: project.path } : null,
      canEdit: level >= editLevel,
    };
  });
}

type Owner =
  | { scope: "project"; projectId: number; path: string }
  | { scope: "group"; path: string };

/** The Learning's owner, if the viewer can see it at all. */
async function ownerOf(
  sql: Sql,
  viewer: Viewer,
  projects: VisibleProject[],
  id: number,
): Promise<Owner | undefined> {
  const [row] = await sql<
    { projectId: string | null; groupPath: string | null }[]
  >`
    select project_id as "projectId", group_path as "groupPath" from learning
    where id = ${id} and forge_instance_id = ${viewer.forgeInstanceId}`;
  if (!row) return undefined;
  if (row.groupPath !== null)
    return groupsAbove(projects).includes(row.groupPath)
      ? { scope: "group", path: row.groupPath }
      : undefined;
  const project = projects.find((p) => p.id === Number(row.projectId));
  return project
    ? { scope: "project", projectId: project.id, path: project.path }
    : undefined;
}

/** The owner a change was authorized for, as the store checks it. */
const ownerKey = (owner: Owner): LearningOwner =>
  owner.scope === "project"
    ? { projectId: owner.projectId }
    : { groupPath: owner.path };

/** Whether the viewer is a Maintainer of the owner now, as the Forge answers. */
async function maintains(deps: Deps, viewer: Viewer, owner: Owner) {
  const role =
    owner.scope === "project"
      ? await liveRole(deps, viewer, owner.projectId)
      : await liveGroupRole(deps, viewer, owner.path);
  if (role === undefined) return noAnswer();
  if (role < editLevel) return needsMaintainer(owner.path);
  return undefined;
}

const result = (changed: { ok: true } | { ok: false; error: EditRefusal }) =>
  changed.ok
    ? done
    : changed.error.kind === "unknown"
      ? unknown()
      : refused(409, refusalMessage(changed.error));

/** Accepts a pending Project Learning, or disables or enables any Learning. */
export async function changeViewerLearning(
  deps: Deps,
  viewer: Viewer,
  projects: VisibleProject[],
  id: number,
  action: LearningAction,
) {
  const { sql, host } = deps;
  const owner = await ownerOf(sql, viewer, projects, id);
  if (!owner) return unknown();
  const refusal = await maintains(deps, viewer, owner);
  if (refusal) return refusal;
  if (action === "enable")
    return result(
      await setLearningState(
        sql,
        id,
        "active",
        host.learningCaps,
        ownerKey(owner),
      ),
    );
  if (owner.scope === "group")
    return action === "disable"
      ? result(
          await setLearningState(
            sql,
            id,
            "disabled",
            host.learningCaps,
            ownerKey(owner),
          ),
        )
      : refused(409, "A group Learning is never pending.");
  const target = {
    forgeInstanceId: viewer.forgeInstanceId,
    projectId: owner.projectId,
    projectPath: owner.path,
  };
  return result(
    action === "accept"
      ? await acceptLearning(
          sql,
          target,
          id,
          viewer.username,
          host.learningCaps,
        )
      : await forgetLearning(sql, target, id),
  );
}

/** A new active Learning of a Project or group the viewer maintains. */
export async function createViewerLearning(
  deps: Deps,
  viewer: Viewer,
  projects: VisibleProject[],
  learning: NewWebLearning,
) {
  const project =
    learning.scope === "project"
      ? projects.find((p) => p.id === learning.projectId)
      : undefined;
  const owner: Owner | undefined =
    learning.scope === "group"
      ? groupsAbove(projects).includes(learning.groupPath)
        ? { scope: "group", path: learning.groupPath }
        : undefined
      : project && {
          scope: "project",
          projectId: project.id,
          path: project.path,
        };
  if (!owner)
    return refused(
      404,
      learning.scope === "group"
        ? "This group does not exist."
        : "This Project does not exist.",
    );
  const refusal = await maintains(deps, viewer, owner);
  if (refusal) return refusal;
  const added = await addLearning(
    deps.sql,
    owner.scope === "group"
      ? { forgeInstanceId: viewer.forgeInstanceId, groupPath: owner.path }
      : {
          forgeInstanceId: viewer.forgeInstanceId,
          projectId: owner.projectId,
          projectPath: owner.path,
        },
    {
      text: learning.text,
      active: true,
      source: "web",
      author: viewer.username,
    },
    deps.host.learningCaps,
  );
  return added.ok
    ? ({ ok: true, id: added.value.id } as const)
    : refused(409, refusalMessage(added.error));
}

/** Replaces the text of a Learning the viewer maintains. */
export async function editViewerLearning(
  deps: Deps,
  viewer: Viewer,
  projects: VisibleProject[],
  id: number,
  text: string,
) {
  const owner = await ownerOf(deps.sql, viewer, projects, id);
  if (!owner) return unknown();
  const refusal = await maintains(deps, viewer, owner);
  if (refusal) return refusal;
  return result(
    await editLearning(
      deps.sql,
      id,
      text,
      deps.host.learningCaps,
      ownerKey(owner),
    ),
  );
}

/**
 * Moves an active Project Learning to a group above the Project: the viewer
 * maintains both the Project and the group.
 */
export async function promoteViewerLearning(
  deps: Deps,
  viewer: Viewer,
  projects: VisibleProject[],
  id: number,
  groupPath: string,
) {
  const owner = await ownerOf(deps.sql, viewer, projects, id);
  if (owner?.scope !== "project") return unknown();
  if (!owner.path.startsWith(`${groupPath}/`))
    return result({
      ok: false,
      error: { kind: "not_above", groupPath },
    });
  for (const scope of [owner, { scope: "group", path: groupPath } as const]) {
    const refusal = await maintains(deps, viewer, scope);
    if (refusal) return refusal;
  }
  return result(
    await promoteLearning(deps.sql, id, groupPath, ownerKey(owner)),
  );
}

/** Restores a reset of a Project the viewer maintains. */
export async function restoreViewerReset(
  deps: Deps,
  viewer: Viewer,
  projects: VisibleProject[],
  resetId: number,
) {
  const projectId = await resetProject(deps.sql, resetId);
  const project = projects.find((p) => p.id === projectId);
  if (!project) return refused(404, "This reset does not exist.");
  const refusal = await maintains(deps, viewer, {
    scope: "project",
    projectId: project.id,
    path: project.path,
  });
  if (refusal) return refusal;
  const restored = await restoreReset(
    deps.sql,
    resetId,
    project.id,
    deps.host.learningCaps,
  );
  return { ok: true, ...restored } as const;
}
