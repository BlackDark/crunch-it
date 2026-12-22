import { type HostConfig, providerIdOf, trimSlashes } from "@crunch-it/core";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import rootPackage from "../../../../package.json" with { type: "json" };
import {
  projectSettings,
  type SettingsHost,
} from "../config/project-settings.ts";
import type { Sql } from "../db/client.ts";
import { spendStatus } from "../publishing/budgets.ts";
import type { ForgeAccess } from "../publishing/forge-context.ts";
import { runStopReasons } from "../scheduling/stop-reasons.ts";
import { modelUsage } from "../usage/model-usage.ts";
import {
  findingPrecision,
  type UsageQuery,
  usageGroupings,
  usageReport,
} from "../usage/usage.ts";
import {
  editLevel,
  liveRole,
  type Viewer,
  type VisibleProject,
  viewerOf,
  visibleProjects,
} from "./access.ts";
import { signInForges, type WebAuth } from "./auth.ts";
import {
  authorList,
  changeRequestDetail,
  changeRequestList,
  changeRequestSorts,
  changeRequestStates,
  projectDetail,
  runDetail,
} from "./change-requests.ts";
import {
  changeViewerLearning,
  createViewerLearning,
  editViewerLearning,
  learningActions,
  promoteViewerLearning,
  restoreViewerReset,
  ruleText,
  viewerGroups,
  viewerLearnings,
} from "./learnings.ts";
import { dayMs, overviewOf } from "./overview.ts";
import {
  type AcknowledgeError,
  acknowledgeRun,
  activeRuns,
  finishedRuns,
  finishedStates,
  queueSummary,
} from "./runs.ts";

export type WebApiDeps = {
  sql: Sql;
  auth: WebAuth;
  host: Pick<
    HostConfig,
    "forges" | "budgets" | "learningCaps" | "publicUrl" | "showAuthors"
  > &
    SettingsHost;
  forge: ForgeAccess;
  now?: () => Date;
};

type Env = { Variables: { viewer: Viewer } };

/** The author filter's value for Change Requests with no known author. */
export const unknownAuthor = "(unknown)";

const day = z.iso.date();
const author = z.string().min(1).max(255).optional();
const range = z.object({ since: day, until: day });
const project = z.coerce.number().int().optional();
const page = z.coerce.number().int().positive().default(1);
const usageParams = range.extend({
  by: z.enum(usageGroupings).optional(),
  project,
  author,
});
const modelParams = usageParams.omit({ by: true }).extend({
  by: z.enum(["model", "purpose", "model_purpose"]),
});
const changeRequestParams = range.extend({
  project,
  state: z.enum(changeRequestStates).optional(),
  q: z.string().max(200).optional(),
  author,
  sort: z.enum(changeRequestSorts).default("cost"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  silent: z.stringbool().default(false),
  page,
});
const finishedParams = range.extend({
  project,
  state: z.enum(finishedStates).optional(),
  stopReason: z.enum(runStopReasons).optional(),
  attention: z.stringbool().default(false),
  acknowledged: z.stringbool().default(false),
  silent: z.stringbool().default(false),
  author,
  page,
});
const rowId = z.object({ id: z.coerce.number().int().positive() });

const acknowledgeStatus = {
  "not found": 404,
  forbidden: 403,
  "not needing attention": 409,
  "no forge answer": 503,
} as const satisfies Record<AcknowledgeError, number>;

/** A JSON body; a refusal names the first problem, like every other error. */
const json = <T extends z.ZodType>(schema: T) =>
  zValidator("json", schema, (result, c) => {
    if (!result.success)
      return c.json(
        { error: result.error.issues[0]?.message ?? "invalid request" },
        400,
      );
  });

/**
 * The web app's JSON API under `/api`: sign-in through Better Auth, then the
 * Projects, usage, budgets and Learnings of the Projects the user may see.
 */
export function webApi(deps: WebApiDeps) {
  const { sql, auth, host } = deps;
  const now = deps.now ?? (() => new Date());
  const origin = new URL(host.publicUrl ?? "http://localhost").origin;
  const access = { sql, host, forge: deps.forge };

  const app = new Hono<Env>().basePath("/api");

  app.on(["GET", "POST"], "/auth/*", (c) => auth.handler(c.req.raw));

  // Cookies ride along on cross-site requests; changes must come from the app.
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.header("origin") !== origin)
      return c.json({ error: "cross-origin request refused" }, 403);
    await next();
  });

  const signedIn = new Hono<Env>().use(async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    const viewer = session && (await viewerOf(access, session.user.id));
    if (!viewer) return c.json({ error: "not signed in" }, 401);
    c.set("viewer", viewer);
    await next();
  });

  const projectsOf = (viewer: Viewer) => visibleProjects(access, viewer, now());

  /** Projects whose Change Request authors the viewer may see (issue #87). */
  const authorProjects = (projects: VisibleProject[]) =>
    host.showAuthors
      ? projects.filter((p) => p.accessLevel >= editLevel).map((p) => p.id)
      : [];

  /**
   * The Projects a request covers: with an author filter, only those whose
   * authors the viewer sees. Without `showAuthors` a filter is refused.
   */
  const scopeOf = async (
    viewer: Viewer,
    query: { project?: number; author?: string },
  ) => {
    if (query.author !== undefined && !host.showAuthors) return undefined;
    const projects = await projectsOf(viewer);
    const shown = authorProjects(projects);
    return {
      projects: projects.filter(
        (p) =>
          (query.project === undefined || p.id === query.project) &&
          (query.author === undefined || shown.includes(p.id)),
      ),
      authorProjects: shown,
      author:
        query.author === undefined
          ? undefined
          : query.author === unknownAuthor
            ? null
            : query.author,
    };
  };

  const days = (query: { since: string; until: string }) => ({
    since: new Date(`${query.since}T00:00:00Z`),
    // Inclusive in the API: the whole last day counts.
    until: new Date(new Date(`${query.until}T00:00:00Z`).getTime() + dayMs),
  });

  /** The visible Projects (or the one asked for) over whole UTC days. */
  const usageScope = async (
    viewer: Viewer,
    query: Omit<z.infer<typeof usageParams>, "by"> & { by?: string },
  ): Promise<UsageQuery | undefined> => {
    const scope = await scopeOf(viewer, query);
    if (!scope) return undefined;
    return {
      forge: viewer.baseUrl,
      projectIds: scope.projects.map((p) => p.id),
      author: scope.author,
      withoutSilentSkips: true,
      ...days(query),
      by: usageGroupings.find((by) => by === query.by),
    };
  };

  const authorsOff = { error: "authors are not shown on this instance" };

  const routes = app
    .get("/providers", (c) =>
      c.json(
        signInForges(host).map((forge) => ({
          id: providerIdOf(forge.baseUrl),
          kind: forge.kind,
          label: new URL(trimSlashes(forge.baseUrl)).host,
        })),
      ),
    )
    .route(
      "/",
      signedIn
        .get("/me", (c) => {
          const viewer = c.get("viewer");
          return c.json({
            username: viewer.username,
            name: viewer.name,
            image: viewer.image,
            forge: viewer.baseUrl,
            admin: viewer.admin,
            showAuthors: host.showAuthors,
            // Behind sign-in, so strangers cannot match it to known flaws.
            version: rootPackage.version,
          });
        })
        .get("/projects", async (c) => {
          const projects = await projectsOf(c.get("viewer"));
          return c.json(
            projects.map((p) => ({
              id: p.id,
              path: p.path,
              accessLevel: p.accessLevel,
              canEdit: p.accessLevel >= editLevel,
            })),
          );
        })
        .get("/overview", async (c) => {
          const viewer = c.get("viewer");
          const projects = await projectsOf(viewer);
          const overview = await overviewOf(deps, viewer, projects, now());
          if (!overview.ok)
            return c.json({ error: "usage is not available" }, 500);
          return c.json(overview.value);
        })
        .get("/usage", zValidator("query", usageParams), async (c) => {
          const query = c.req.valid("query");
          const scope = await usageScope(c.get("viewer"), query);
          if (!scope) return c.json(authorsOff, 400);
          const report = await usageReport(sql, scope);
          if (!report.ok) return c.json({ error: report.error }, 400);
          return c.json(report.value);
        })
        .get("/models", zValidator("query", modelParams), async (c) => {
          const query = c.req.valid("query");
          const scope = await usageScope(c.get("viewer"), query);
          if (!scope) return c.json(authorsOff, 400);
          const rows = await modelUsage(sql, scope, query.by);
          if (!rows.ok) return c.json({ error: rows.error }, 400);
          return c.json(rows.value);
        })
        .get(
          "/change-requests",
          zValidator("query", changeRequestParams),
          async (c) => {
            const query = c.req.valid("query");
            const scope = await scopeOf(c.get("viewer"), query);
            if (!scope) return c.json(authorsOff, 400);
            return c.json(
              await changeRequestList(sql, scope.projects, {
                ...days(query),
                project: query.project,
                state: query.state,
                search: query.q,
                author: scope.author,
                authorProjects: scope.authorProjects,
                sort: query.sort,
                desc: query.dir === "desc",
                page: query.page,
                silent: query.silent,
              }),
            );
          },
        )
        .get("/authors", zValidator("query", range), async (c) => {
          if (!host.showAuthors) return c.json(authorsOff, 404);
          const query = c.req.valid("query");
          const { since, until } = days(query);
          const projects = await projectsOf(c.get("viewer"));
          return c.json(
            await authorList(sql, authorProjects(projects), since, until),
          );
        })
        .get("/change-requests/:id", zValidator("param", rowId), async (c) => {
          const projects = await projectsOf(c.get("viewer"));
          const detail = await changeRequestDetail(
            sql,
            projects,
            c.req.valid("param").id,
            authorProjects(projects),
          );
          if (!detail) return c.json({ error: "not found" }, 404);
          return c.json(detail);
        })
        .get("/queue", async (c) => {
          const projects = await projectsOf(c.get("viewer"));
          const [active, summary] = await Promise.all([
            activeRuns(sql, projects),
            queueSummary(sql, now()),
          ]);
          return c.json({ ...active, summary });
        })
        .get("/runs", zValidator("query", finishedParams), async (c) => {
          const query = c.req.valid("query");
          const scope = await scopeOf(c.get("viewer"), query);
          if (!scope) return c.json(authorsOff, 400);
          return c.json(
            await finishedRuns(sql, scope.projects, {
              ...query,
              ...days(query),
              author: scope.author,
            }),
          );
        })
        .get("/runs/:id", zValidator("param", rowId), async (c) => {
          const projects = await projectsOf(c.get("viewer"));
          const detail = await runDetail(
            sql,
            projects,
            c.req.valid("param").id,
          );
          if (!detail) return c.json({ error: "not found" }, 404);
          return c.json(detail);
        })
        .on(
          ["POST", "DELETE"],
          "/runs/:id/acknowledge",
          zValidator("param", rowId),
          async (c) => {
            const viewer = c.get("viewer");
            const done = await acknowledgeRun(
              sql,
              await projectsOf(viewer),
              (projectId) => liveRole(access, viewer, projectId),
              c.req.valid("param").id,
              c.req.method === "POST" ? viewer.username : null,
            );
            if (done.ok) return c.json({ ok: true });
            const status = acknowledgeStatus[done.error];
            return c.json({ error: done.error }, status);
          },
        )
        .get("/projects/:id", zValidator("param", rowId), async (c) => {
          const viewer = c.get("viewer");
          const projects = await projectsOf(viewer);
          const detail = await projectDetail(
            sql,
            projects,
            c.req.valid("param").id,
          );
          if (!detail) return c.json({ error: "not found" }, 404);
          const project = projects.filter((p) => p.id === detail.id);
          const caps = await spendStatus(
            sql,
            host,
            { id: viewer.forgeInstanceId, baseUrl: viewer.baseUrl },
            project,
            now(),
          );
          return c.json({
            ...detail,
            caps: caps.filter((cap) => Object.keys(cap.caps).length > 0),
          });
        })
        .get(
          "/projects/:id/settings",
          zValidator("param", rowId),
          async (c) => {
            const id = c.req.valid("param").id;
            const project = (await projectsOf(c.get("viewer"))).find(
              (p) => p.id === id,
            );
            if (!project) return c.json({ error: "not found" }, 404);
            // Group settings can sit in Projects that others cannot read.
            if (project.accessLevel < editLevel)
              return c.json(
                { error: "Seeing the settings needs the Maintainer role." },
                403,
              );
            const settings = await projectSettings(
              sql,
              { host, access: deps.forge, signal: c.req.raw.signal },
              id,
            );
            if (!settings.ok) {
              // The detail can name a variable; only the log gets it.
              console.error(`settings of project ${id}: ${settings.error}`);
              return c.json(
                { error: "The settings could not be read from the Forge." },
                502,
              );
            }
            return c.json(settings.value);
          },
        )
        .get("/precision", zValidator("query", usageParams), async (c) => {
          const query = c.req.valid("query");
          const scope = await usageScope(c.get("viewer"), query);
          if (!scope) return c.json(authorsOff, 400);
          const precision = await findingPrecision(sql, scope);
          if (!precision.ok) return c.json({ error: precision.error }, 400);
          return c.json(precision.value);
        })
        .get("/learnings", async (c) => {
          const viewer = c.get("viewer");
          const projects = await projectsOf(viewer);
          return c.json(await viewerLearnings(access, viewer, projects));
        })
        .get("/groups", async (c) => {
          const viewer = c.get("viewer");
          const projects = await projectsOf(viewer);
          return c.json(await viewerGroups(access, viewer, projects));
        })
        .post(
          "/learnings",
          json(
            z.discriminatedUnion("scope", [
              z.object({
                scope: z.literal("project"),
                projectId: z.number().int().positive(),
                text: ruleText,
              }),
              z.object({
                scope: z.literal("group"),
                groupPath: z.string().min(1),
                text: ruleText,
              }),
            ]),
          ),
          async (c) => {
            const viewer = c.get("viewer");
            const projects = await projectsOf(viewer);
            const created = await createViewerLearning(
              access,
              viewer,
              projects,
              c.req.valid("json"),
            );
            if (!created.ok)
              return c.json({ error: created.error }, created.status);
            return c.json({ id: created.id }, 201);
          },
        )
        .put(
          "/learnings/:id",
          zValidator("param", rowId),
          json(z.object({ text: ruleText })),
          async (c) => {
            const viewer = c.get("viewer");
            const projects = await projectsOf(viewer);
            const edited = await editViewerLearning(
              access,
              viewer,
              projects,
              c.req.valid("param").id,
              c.req.valid("json").text,
            );
            if (!edited.ok)
              return c.json({ error: edited.error }, edited.status);
            return c.json({ ok: true });
          },
        )
        .post(
          "/learnings/:id/promote",
          zValidator("param", rowId),
          json(z.object({ groupPath: z.string().min(1) })),
          async (c) => {
            const viewer = c.get("viewer");
            const projects = await projectsOf(viewer);
            const promoted = await promoteViewerLearning(
              access,
              viewer,
              projects,
              c.req.valid("param").id,
              c.req.valid("json").groupPath,
            );
            if (!promoted.ok)
              return c.json({ error: promoted.error }, promoted.status);
            return c.json({ ok: true });
          },
        )
        .post(
          "/learnings/:id/:action",
          zValidator(
            "param",
            rowId.extend({ action: z.enum(learningActions) }),
          ),
          async (c) => {
            const viewer = c.get("viewer");
            const { id, action } = c.req.valid("param");
            const projects = await projectsOf(viewer);
            const changed = await changeViewerLearning(
              access,
              viewer,
              projects,
              id,
              action,
            );
            if (!changed.ok)
              return c.json({ error: changed.error }, changed.status);
            return c.json({ ok: true });
          },
        )
        .post("/resets/:id/restore", zValidator("param", rowId), async (c) => {
          const viewer = c.get("viewer");
          const projects = await projectsOf(viewer);
          const restored = await restoreViewerReset(
            access,
            viewer,
            projects,
            c.req.valid("param").id,
          );
          if (!restored.ok)
            return c.json({ error: restored.error }, restored.status);
          return c.json({
            restored: restored.restored,
            overCap: restored.overCap,
          });
        }),
    );

  return routes;
}

export type WebApi = ReturnType<typeof webApi>;
