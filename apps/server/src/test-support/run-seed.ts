import postgres from "postgres";
import { onTestFinished } from "vitest";
import { createMigratedTestDatabase } from "./database.ts";

export type SeedFinding = {
  state: string;
  severity?: string;
  category?: string;
};

export type SeedCall = {
  /** The engine's role; `review` by default. */
  role?: string;
  fallback?: boolean;
  model?: string;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost: number | null;
  /** When the call was made; now by default. */
  at?: string;
};

export type SeedRun = {
  path: string;
  forge?: string;
  kind?: string;
  state?: string;
  stopReason?: string | null;
  createdAt?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  notBefore?: string;
  calls?: SeedCall[];
  findings?: (string | SeedFinding)[];
  commands?: number;
  /** Webhook events of the Run's Change Request, by outcome; null is unprocessed. */
  events?: (string | null)[];
};

/**
 * A migrated database with Runs on Projects across Forges. Each Run gets its
 * own Change Request on the project row of its Forge and path.
 */
export async function seedRuns(runs: SeedRun[]) {
  const databaseUrl = await createMigratedTestDatabase();
  const sql = postgres(databaseUrl, { max: 2, onnotice: () => {} });
  onTestFinished(() => sql.end());
  const forges = new Map<string, number>();
  const projects = new Map<string, number>();
  let iid = 0;
  let delivery = 0;
  for (const run of runs) {
    const baseUrl = run.forge ?? "https://a.test";
    if (!forges.has(baseUrl)) {
      const [forge] = await sql<{ id: string }[]>`
        insert into forge_instance (kind, base_url) values ('gitlab', ${baseUrl})
        returning id`;
      await sql`
        insert into forge_credential (forge_instance_id, name, secret_ref)
        values (${forge?.id ?? 0}, 'bot', 'BOT_TOKEN')`;
      forges.set(baseUrl, Number(forge?.id));
    }
    const forgeId = forges.get(baseUrl) ?? 0;
    const projectKey = `${baseUrl} ${run.path}`;
    if (!projects.has(projectKey)) {
      const [project] = await sql<{ id: string }[]>`
        insert into project (forge_instance_id, credential_id, external_id, path, register_webhook)
        values (${forgeId},
          (select id from forge_credential where forge_instance_id = ${forgeId}),
          ${projects.size + 1}, ${run.path}, false)
        returning id`;
      projects.set(projectKey, Number(project?.id));
    }
    const projectId = projects.get(projectKey) ?? 0;
    iid += 1;
    const [changeRequest] = await sql<{ id: string }[]>`
      insert into change_request (project_id, iid)
      values (${projectId}, ${iid}) returning id`;
    const changeRequestId = Number(changeRequest?.id);
    const [row] = await sql<{ id: string }[]>`
      insert into run (change_request_id, project_path, kind, state, stop_reason,
        not_before, max_wait_at, created_at, started_at, finished_at)
      values (${changeRequestId}, ${run.path}, ${run.kind ?? "review"},
        ${run.state ?? "completed"}, ${run.stopReason ?? null},
        ${run.notBefore ?? sql`now()`}, now(), ${run.createdAt ?? sql`now()`},
        ${run.startedAt ?? null}, ${run.finishedAt ?? null})
      returning id`;
    const runId = Number(row?.id);
    for (const call of run.calls ?? [])
      await sql`
        insert into model_call (run_id, role, fallback, model, input_tokens,
          output_tokens, cached_tokens, cache_write_tokens, cost, created_at)
        values (${runId}, ${call.role ?? "review"}, ${call.fallback ?? false},
          ${call.model ?? "m"}, ${call.input},
          ${call.output}, ${call.cacheRead ?? 3}, ${call.cacheWrite ?? 4},
          ${call.cost}, ${call.at ?? sql`now()`})`;
    for (const seeded of run.findings ?? []) {
      const finding = typeof seeded === "string" ? { state: seeded } : seeded;
      await sql`
        insert into finding (change_request_id, first_run_id, severity, category,
          message, path, start_line, end_line, side, state)
        values (${changeRequestId}, ${runId}, ${finding.severity ?? "high"},
          ${finding.category ?? "bug"}, 'm', 'a.ts', 1, 1, 'new', ${finding.state})`;
    }
    const event = async (outcome: string | null) => {
      delivery += 1;
      const [stored] = await sql<{ id: string }[]>`
        insert into event (project_id, change_request_id, kind, payload,
          delivery_id, processed_at, outcome)
        values (${projectId}, ${changeRequestId}, 'note', '{}', ${`d-${delivery}`},
          ${outcome === null ? null : sql`now()`}, ${outcome})
        returning id`;
      return Number(stored?.id);
    };
    for (let i = 0; i < (run.commands ?? 0); i++)
      await sql`
        insert into run_trigger (run_id, event_id, discussion_id, note_id, kind)
        values (${runId}, ${await event("command")}, 'd', ${i + 1}, 'command')`;
    for (const outcome of run.events ?? []) await event(outcome);
  }
  return { sql, databaseUrl };
}
