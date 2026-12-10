import { type HostConfig, providerIdOf, trimSlashes } from "@crunch-it/core";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { Sql } from "../db/client.ts";
import { runKind } from "../db/schema.ts";
import {
  acceptLearning,
  expirePending,
  forgetLearning,
  type LearningRefusal,
  learningsOf,
  setLearningState,
} from "../learnings/learning-store.ts";
import { spendStatus } from "../publishing/budgets.ts";
import {
  changeRequestUrl,
  type ForgeAccess,
} from "../publishing/forge-context.ts";
import { type UsageRow, usageGroupings, usageReport } from "../usage/usage.ts";
import {
  editLevel,
  liveRole,
  type Viewer,
  viewerOf,
  visibleProjects,
} from "./access.ts";
import { signInForges, type WebAuth } from "./auth.ts";

export type WebApiDeps = {
  sql: Sql;
  auth: WebAuth;
  host: Pick<HostConfig, "forges" | "budgets" | "learningCaps" | "publicUrl">;
  forge: ForgeAccess;
  now?: () => Date;
};

type Env = { Variables: { viewer: Viewer } };

const day = z.iso.date();
const dayMs = 24 * 60 * 60 * 1000;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const utcDay = (date: Date) =>
  new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );

const runs = (row: UsageRow) =>
  runKind.enumValues.reduce((sum, kind) => sum + row[`runs_${kind}`], 0);

const refusalMessage = (refusal: LearningRefusal) => {
  if (refusal.kind === "unknown") return "This Learning does not exist.";
  if (refusal.kind === "not_pending")
    return `This Learning is ${refusal.state}.`;
  return `The Project reached its cap of ${refusal.limit} ${refusal.cap === "pending" ? "pending Learnings" : refusal.cap === "active" ? "active Learnings" : "bytes of active Learnings"}.`;
};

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
          const today = utcDay(now());
          const since = new Date(today.getTime() - 29 * dayMs);
          const until = new Date(today.getTime() + dayMs);
          const month = new Date(
            Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
          );
          const scope = {
            forge: viewer.baseUrl,
            projectIds: projects.map((p) => p.id),
          };
          await expirePending(sql);
          const [daily, monthByProject, caps, pending] = await Promise.all([
            usageReport(sql, { ...scope, since, until, by: "day" }),
            usageReport(sql, { ...scope, since: month, until, by: "project" }),
            spendStatus(
              sql,
              host,
              { id: viewer.forgeInstanceId, baseUrl: viewer.baseUrl },
              projects,
              now(),
            ),
            projects.length === 0
              ? Promise.resolve([{ count: 0 }])
              : sql<{ count: number }[]>`
                  select count(*)::int as count from learning
                  where state = 'pending'
                    and project_id = any(${projects.map((p) => p.id)})`,
          ]);
          if (!daily.ok || !monthByProject.ok)
            return c.json({ error: "usage is not available" }, 500);
          const byDay = new Map(daily.value.map((row) => [row.key, row]));
          return c.json({
            month: isoDay(month).slice(0, 7),
            costByDay: Array.from({ length: 30 }, (_, i) => {
              const key = isoDay(new Date(since.getTime() + i * dayMs));
              const row = byDay.get(key);
              return {
                day: key,
                costUsd: row?.cost_usd ?? 0,
                runs: row ? runs(row) : 0,
              };
            }),
            monthByProject: monthByProject.value
              .map((row) => ({
                path: row.key,
                costUsd: row.cost_usd,
                costIsLowerBound: row.cost_is_lower_bound,
                runs: runs(row),
                findings:
                  row.findings_open +
                  row.findings_fixed +
                  row.findings_dismissed,
                tokens:
                  row.tokens_input +
                  row.tokens_output +
                  row.tokens_cache_read +
                  row.tokens_cache_write,
              }))
              .sort((a, b) => b.costUsd - a.costUsd),
            caps: caps.filter((cap) => Object.keys(cap.caps).length > 0),
            pendingLearnings: pending[0]?.count ?? 0,
            projects: projects.length,
          });
        })
        .get(
          "/usage",
          zValidator(
            "query",
            z.object({
              since: day,
              until: day,
              by: z.enum(usageGroupings).optional(),
              project: z.coerce.number().int().optional(),
            }),
          ),
          async (c) => {
            const viewer = c.get("viewer");
            const query = c.req.valid("query");
            const projects = await projectsOf(viewer);
            const ids = projects
              .filter(
                (p) => query.project === undefined || p.id === query.project,
              )
              .map((p) => p.id);
            const report = await usageReport(sql, {
              forge: viewer.baseUrl,
              projectIds: ids,
              since: new Date(`${query.since}T00:00:00Z`),
              // Inclusive in the API: the whole last day counts.
              until: new Date(
                new Date(`${query.until}T00:00:00Z`).getTime() + dayMs,
              ),
              by: query.by,
            });
            if (!report.ok) return c.json({ error: report.error }, 400);
            return c.json(report.value);
          },
        )
        .get("/learnings", async (c) => {
          const viewer = c.get("viewer");
          const projects = await projectsOf(viewer);
          const byId = new Map(projects.map((p) => [p.id, p]));
          const learnings = await learningsOf(
            sql,
            viewer.forgeInstanceId,
            projects,
          );
          return c.json(
            learnings.map((learning) => {
              const project =
                learning.projectId === null
                  ? undefined
                  : byId.get(learning.projectId);
              const { origin } = learning;
              return {
                ...learning,
                // Only Projects the viewer sees get a link; a group Learning
                // may come from a Project they cannot open.
                origin:
                  origin && projects.some((p) => p.path === origin.projectPath)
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
                project: project
                  ? { id: project.id, path: project.path }
                  : null,
                canEdit: (project?.accessLevel ?? 0) >= editLevel,
              };
            }),
          );
        })
        .post(
          "/learnings/:id/:action",
          zValidator(
            "param",
            z.object({
              id: z.coerce.number().int().positive(),
              action: z.enum(["accept", "disable", "enable"]),
            }),
          ),
          async (c) => {
            const viewer = c.get("viewer");
            const { id, action } = c.req.valid("param");
            const [owner] = await sql<
              { projectId: string | null; path: string | null }[]
            >`
              select l.project_id as "projectId", p.path
              from learning l left join project p on p.id = l.project_id
              where l.id = ${id} and l.forge_instance_id = ${viewer.forgeInstanceId}`;
            const visible = (await projectsOf(viewer)).some(
              (p) => p.id === Number(owner?.projectId),
            );
            if (!owner || owner.projectId === null || !visible)
              return c.json({ error: "This Learning does not exist." }, 404);
            const projectId = Number(owner.projectId);
            const role = await liveRole(access, viewer, projectId);
            if (role === undefined)
              return c.json(
                { error: "The Forge did not answer; try again." },
                503,
              );
            if (role < editLevel)
              return c.json(
                { error: "Changing Learnings needs the Maintainer role." },
                403,
              );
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
                  : await setLearningState(
                      sql,
                      id,
                      "active",
                      host.learningCaps,
                    );
            if (!result.ok)
              return c.json({ error: refusalMessage(result.error) }, 409);
            return c.json({ ok: true });
          },
        ),
    );

  return routes;
}

export type WebApi = ReturnType<typeof webApi>;
