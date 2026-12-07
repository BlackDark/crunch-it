import type { HostConfig, Role } from "@crunch-it/core";
import { serve } from "@hono/node-server";
import { connect, isReachable } from "./db/client.ts";
import { healthApp } from "./health.ts";
import type { Result } from "./host-config.ts";

export const defaultPorts: Record<Role, number> = {
  api: 8080,
  worker: 8081,
  runner: 8082,
  builder: 8083,
  all: 8080,
};

function listen(app: ReturnType<typeof healthApp>, port: number) {
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`listening on port ${info.port}`);
  });
}

export async function startRole(
  role: Role,
  config: HostConfig,
): Promise<Result<void>> {
  const port = config.port ?? defaultPorts[role];
  if (role === "runner") {
    listen(healthApp(role), port);
    return { ok: true, value: undefined };
  }
  if (config.databaseUrl === undefined) {
    return { ok: false, error: `databaseUrl: required for ${role}` };
  }
  const sql = await connect(config.databaseUrl);
  if (!sql.ok) return sql;
  listen(
    healthApp(role, () => isReachable(sql.value)),
    port,
  );
  return { ok: true, value: undefined };
}
