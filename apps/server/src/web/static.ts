import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

/** Paths the app routes itself: not the API and not a file name. */
const isAppRoute = (path: string) =>
  !/^\/api(\/|$)/.test(path) && !/\.[a-z0-9]+$/i.test(path);

/**
 * The built web app from `dir`: hashed assets cached for a year, and
 * index.html, never cached, for every path the app routes itself.
 */
export function webStatic(dir: string) {
  return new Hono()
    .use("*", async (c, next) => {
      await next();
      if (!c.res.ok || c.req.path.startsWith("/api/")) return;
      c.header(
        "cache-control",
        c.req.path.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      );
    })
    .get("*", serveStatic({ root: dir }))
    .get("*", (c, next) =>
      isAppRoute(c.req.path)
        ? serveStatic({ root: dir, path: "index.html" })(c, next)
        : next(),
    );
}
