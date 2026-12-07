import type postgres from "postgres";

export type ProjectSetup = {
  externalId?: number;
  botUserId?: number;
  enabled?: boolean;
};

export async function seedProject(sql: postgres.Sql, setup: ProjectSetup) {
  const [forge] = await sql<{ id: string }[]>`
    insert into forge_instance (kind, base_url)
    values ('gitlab', 'https://gitlab.example.com') returning id`;
  const [credential] = await sql<{ id: string }[]>`
    insert into forge_credential (forge_instance_id, name, secret_ref, bot_user_id, bot_username)
    values (${forge?.id ?? 0}, 'bot', 'BOT_TOKEN', ${setup.botUserId ?? 20}, 'project_1_bot_crunch_it')
    returning id`;
  const [project] = await sql<{ id: string }[]>`
    insert into project (forge_instance_id, credential_id, external_id, path, register_webhook, enabled)
    values (${forge?.id ?? 0}, ${credential?.id ?? 0}, ${setup.externalId ?? 8}, 'acme/app', true, ${setup.enabled ?? true})
    returning id`;
  return { forgeInstanceId: Number(forge?.id), projectId: Number(project?.id) };
}
