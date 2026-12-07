import type { Role } from "@crunch-it/core";
import { Hono } from "hono";

export function healthApp(
  role: Role,
  databaseReachable?: () => Promise<boolean>,
) {
  return new Hono().get("/health", async (c) => {
    if (!databaseReachable) return c.json({ status: "ok", role });
    return (await databaseReachable())
      ? c.json({ status: "ok", role, database: "ok" })
      : c.json({ status: "error", role, database: "error" }, 503);
  });
}
