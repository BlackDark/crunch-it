import { parseArgs } from "node:util";
import { type HostConfig, type Result, trimSlashes } from "@crunch-it/core";
import type { Sql } from "../db/client.ts";
import { forgeInstanceIdOf } from "../db/forge-instance.ts";
import {
  addLearning,
  type GroupTarget,
  type LearningRefusal,
  type LearningTarget,
  type ListedLearning,
  listGroupLearnings,
  listLearnings,
  listProjectLearnings,
  resetProject,
  restoreReset,
  setLearningState,
} from "./learning-store.ts";

const usage = [
  "usage: crunch-it learnings list|export (--project <path> | --group <path>) [--forge <baseUrl>]",
  "       crunch-it learnings add (--project <path> | --group <path>) [--forge <baseUrl>] <rule>",
  "       crunch-it learnings disable|enable <id>",
  "       crunch-it learnings restore --reset <id>",
].join("\n");

const fail = (error: string) => ({ ok: false as const, error });
const done = (value: string) => ({ ok: true as const, value });

type Owner =
  | { kind: "project"; target: LearningTarget }
  | { kind: "group"; target: GroupTarget };

/** The Forge a path lives on: `--forge`, or the only Forge that has it. */
async function forgeFor(
  sql: Sql,
  forge: string | undefined,
  candidates: { id: string; baseUrl: string }[],
  path: string,
): Promise<Result<number>> {
  if (forge !== undefined) {
    const id = await forgeInstanceIdOf(sql, forge);
    return id !== undefined
      ? { ok: true, value: id }
      : fail(`unknown forge ${forge}`);
  }
  if (candidates.length > 1)
    return fail(
      `${path} is on more than one Forge (${candidates.map((c) => c.baseUrl).join(", ")}); choose one with --forge`,
    );
  const [only] = candidates;
  return only
    ? { ok: true, value: Number(only.id) }
    : fail(`unknown path ${path}`);
}

async function owner(
  sql: Sql,
  values: { project?: string; group?: string; forge?: string },
): Promise<Result<Owner>> {
  if ((values.project === undefined) === (values.group === undefined))
    return fail(`give one of --project and --group\n${usage}`);
  if (values.project !== undefined) {
    const path = trimSlashes(values.project);
    const projects = await sql<
      { id: string; forgeId: string; baseUrl: string }[]
    >`
      select p.id, fi.id as "forgeId", fi.base_url as "baseUrl"
      from project p join forge_instance fi on fi.id = p.forge_instance_id
      where p.path = ${path} order by fi.base_url`;
    const forge = await forgeFor(
      sql,
      values.forge,
      projects.map((p) => ({ id: p.forgeId, baseUrl: p.baseUrl })),
      path,
    );
    if (!forge.ok) return forge;
    const project = projects.find((p) => Number(p.forgeId) === forge.value);
    if (!project) return fail(`unknown project ${path}`);
    return {
      ok: true,
      value: {
        kind: "project",
        target: {
          forgeInstanceId: forge.value,
          projectId: Number(project.id),
          projectPath: path,
        },
      },
    };
  }
  const groupPath = trimSlashes(values.group ?? "");
  const forges = await sql<{ id: string; baseUrl: string }[]>`
    select distinct fi.id, fi.base_url as "baseUrl" from forge_instance fi
    where exists (select from project p where p.forge_instance_id = fi.id
                    and starts_with(p.path, ${`${groupPath}/`}))
       or exists (select from learning l where l.forge_instance_id = fi.id
                    and l.group_path = ${groupPath})
    order by fi.base_url`;
  const forge = await forgeFor(sql, values.forge, forges, groupPath);
  if (!forge.ok) return forge;
  return {
    ok: true,
    value: {
      kind: "group",
      target: { forgeInstanceId: forge.value, groupPath },
    },
  };
}

function lines(learnings: ListedLearning[], projectPath?: string) {
  if (learnings.length === 0) return "No Learnings.";
  return learnings
    .map((learning) => {
      const state = learning.stale ? `${learning.state} stale` : learning.state;
      const where =
        learning.scope === "group" ? learning.groupPath : projectPath;
      const text = learning.text.replace(/\s*\n\s*/g, " ");
      return `#${learning.id} ${state} ${learning.scope} ${where}: ${text}`;
    })
    .join("\n");
}

const capError = (error: LearningRefusal) =>
  error.kind === "cap"
    ? `the Project has reached its cap of ${error.limit} ${error.cap} Learnings`
    : "the Learning could not be changed";

const learningId = (value: string | undefined) => {
  const parsed = /^#?(\d+)$/.exec(value ?? "");
  return parsed?.[1] === undefined ? undefined : Number(parsed[1]);
};

/** `crunch-it learnings`: manages Learnings with the database alone. */
export async function runLearningsCommand(
  deps: { sql: Sql; config: Pick<HostConfig, "learningCaps"> },
  args: string[],
): Promise<Result<string>> {
  const [action, ...rest] = args;
  let parsed: {
    values: Record<string, string | undefined>;
    positionals: string[];
  };
  try {
    parsed = parseArgs({
      args: rest,
      strict: true,
      allowPositionals: true,
      options: Object.fromEntries(
        ["project", "group", "forge", "reset"].map((name) => [
          name,
          { type: "string" as const },
        ]),
      ),
    });
  } catch (error) {
    return fail(`${(error as Error).message}\n${usage}`);
  }
  const { values, positionals } = parsed;
  const { sql } = deps;
  switch (action) {
    case "list":
    case "export": {
      if (positionals.length > 0) return fail(usage);
      const found = await owner(sql, values);
      if (!found.ok) return found;
      const { value } = found;
      if (action === "export")
        return done(
          JSON.stringify(
            value.kind === "group"
              ? await listGroupLearnings(sql, value.target)
              : await listProjectLearnings(sql, value.target),
            null,
            2,
          ),
        );
      return done(
        value.kind === "group"
          ? lines(await listGroupLearnings(sql, value.target))
          : lines(
              await listLearnings(sql, value.target),
              value.target.projectPath,
            ),
      );
    }
    case "add": {
      const rule = positionals.join(" ").trim();
      if (rule === "") return fail(`add needs a rule\n${usage}`);
      const found = await owner(sql, values);
      if (!found.ok) return found;
      const added = await addLearning(
        sql,
        found.value.target,
        { text: rule, active: true, source: "cli", author: "cli" },
        deps.config.learningCaps,
      );
      if (!added.ok) return fail(capError(added.error));
      return done(`Learning #${added.value.id} is active.`);
    }
    case "disable":
    case "enable": {
      const id = learningId(positionals[0]);
      if (id === undefined || positionals.length !== 1)
        return fail(`${action} takes one Learning id\n${usage}`);
      const state = action === "enable" ? "active" : "disabled";
      const set = await setLearningState(
        sql,
        id,
        state,
        deps.config.learningCaps,
      );
      if (!set.ok)
        return fail(
          set.error.kind === "unknown"
            ? `unknown Learning #${id}`
            : capError(set.error),
        );
      return done(`Learning #${id} is ${state}.`);
    }
    case "restore": {
      const reset = learningId(values.reset);
      if (reset === undefined || positionals.length > 0)
        return fail(`restore takes --reset <id>\n${usage}`);
      const project = await resetProject(sql, reset);
      const { restored, overCap } =
        project === undefined
          ? { restored: 0, overCap: 0 }
          : await restoreReset(sql, reset, project, deps.config.learningCaps);
      const kept =
        overCap === 0
          ? ""
          : ` ${overCap} active Learning${overCap === 1 ? " stays" : "s stay"} disabled: the Project's cap is reached; restore again once there is room.`;
      return done(
        `Restored ${restored} Learning${restored === 1 ? "" : "s"} of reset ${reset}.${kept}`,
      );
    }
    default:
      return fail(usage);
  }
}
