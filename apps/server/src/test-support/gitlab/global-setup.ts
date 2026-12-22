import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import type { TestProject } from "vitest/node";

const run = promisify(execFile);

export const gitlabUrl =
  process.env.CRUNCH_IT_GITLAB_URL ??
  `http://127.0.0.1:${process.env.CRUNCH_IT_GITLAB_PORT || 58080}`;
const tokenFile = "/etc/gitlab/crunch-it-root-token";

async function inContainer(...args: string[]) {
  const { stdout } = await run(
    "docker",
    ["compose", "--profile", "gitlab", "exec", "-T", "gitlab", ...args],
    { maxBuffer: 1 << 20 },
  );
  return stdout.trim();
}

async function existingRootToken() {
  try {
    return await inContainer("cat", tokenFile);
  } catch {
    return undefined;
  }
}

async function createRootToken() {
  const token = `glpat-${randomBytes(20).toString("hex")}`;
  const script = [
    "user = User.find_by_username('root')",
    "pat = user.personal_access_tokens.build(name: 'crunch-it-harness', scopes: [:api, :sudo, :admin_mode], expires_at: 300.days.from_now)",
    `pat.set_token('${token}')`,
    "pat.save!",
  ].join("; ");
  await inContainer("gitlab-rails", "runner", script);
  await inContainer(
    "sh",
    "-c",
    `umask 077 && printf %s '${token}' > ${tokenFile}`,
  );
  return token;
}

async function allowWebhooksToTheHost(rootToken: string) {
  const response = await fetch(`${gitlabUrl}/api/v4/application/settings`, {
    method: "PUT",
    headers: { "PRIVATE-TOKEN": rootToken, "content-type": "application/json" },
    body: JSON.stringify({
      allow_local_requests_from_web_hooks_and_services: true,
    }),
  });
  if (!response.ok) {
    throw new Error(`cannot change GitLab settings: ${await response.text()}`);
  }
}

/** Idempotent; CI also runs this file directly to build the GitLab seed. */
async function prepareGitlab() {
  const rootToken = (await existingRootToken()) ?? (await createRootToken());
  await allowWebhooksToTheHost(rootToken);
  return rootToken;
}

export default async function setup(project: TestProject) {
  const rootToken = await prepareGitlab();
  project.provide("gitlabUrl", gitlabUrl);
  project.provide("gitlabRootToken", rootToken);
}

if (import.meta.main) await prepareGitlab();

declare module "vitest" {
  export interface ProvidedContext {
    gitlabUrl: string;
    gitlabRootToken: string;
  }
}
