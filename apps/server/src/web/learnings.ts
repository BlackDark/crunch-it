import type { HostConfig } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import {
  acceptLearning,
  forgetLearning,
  type LearningRefusal,
  learningsOf,
  setLearningState,
} from "../learnings/learning-store.ts";
import {
  changeRequestUrl,
  type ForgeAccess,
} from "../publishing/forge-context.ts";
import {
  editLevel,
  liveRole,
  type Viewer,
  type VisibleProject,
} from "./access.ts";

export const learningActions = ["accept", "disable", "enable"] as const;
export type LearningAction = (typeof learningActions)[number];

type Deps = {
  sql: Sql;
  host: Pick<HostConfig, "forges" | "learningCaps">;
  forge: ForgeAccess;
};

const refusalMessage = (refusal: LearningRefusal) => {
  if (refusal.kind === "unknown") return "This Learning does not exist.";
  if (refusal.kind === "not_pending")
    return `This Learning is ${refusal.state}.`;
  const what =
    refusal.cap === "pending"
      ? "pending Learnings"
      : refusal.cap === "active"
        ? "active Learnings"
        : "bytes of active Learnings";
  return `The Project reached its cap of ${refusal.limit} ${what}.`;
};

/** The Learnings of the viewer's Projects, with what the viewer may do. */
export async function viewerLearnings(
  sql: Sql,
  viewer: Viewer,
  projects: VisibleProject[],
) {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const paths = new Set(projects.map((p) => p.path));
  const learnings = await learningsOf(sql, viewer.forgeInstanceId, projects);
  return learnings.map((learning) => {
    const project =
      learning.projectId === null ? undefined : byId.get(learning.projectId);
    const { origin } = learning;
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
      canEdit: (project?.accessLevel ?? 0) >= editLevel,
    };
  });
}

const refused = <S extends 403 | 404 | 409 | 503>(status: S, error: string) =>
  ({ ok: false, status, error }) as const;

/**
 * Accepts, disables or enables a Project Learning for a viewer who holds the
 * Maintainer role on its Project now, as the Forge answers live.
 */
export async function changeViewerLearning(
  deps: Deps,
  viewer: Viewer,
  projects: VisibleProject[],
  id: number,
  action: LearningAction,
) {
  const { sql, host } = deps;
  const [owner] = await sql<
    { projectId: string | null; path: string | null }[]
  >`
    select l.project_id as "projectId", p.path
    from learning l left join project p on p.id = l.project_id
    where l.id = ${id} and l.forge_instance_id = ${viewer.forgeInstanceId}`;
  const projectId = Number(owner?.projectId);
  if (!owner?.projectId || !projects.some((p) => p.id === projectId))
    return refused(404, "This Learning does not exist.");
  const role = await liveRole(deps, viewer, projectId);
  if (role === undefined)
    return refused(503, "The Forge did not answer; try again.");
  if (role < editLevel)
    return refused(403, "Changing Learnings needs the Maintainer role.");
  const target = {
    forgeInstanceId: viewer.forgeInstanceId,
    projectId,
    projectPath: owner.path ?? "",
  };
  const result =
    action === "accept"
      ? await acceptLearning(
          sql,
          target,
          id,
          viewer.username,
          host.learningCaps,
        )
      : action === "disable"
        ? await forgetLearning(sql, target, id)
        : await setLearningState(sql, id, "active", host.learningCaps);
  if (!result.ok) return refused(409, refusalMessage(result.error));
  return { ok: true } as const;
}
