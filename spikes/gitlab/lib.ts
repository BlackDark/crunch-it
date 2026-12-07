import { execFile } from "node:child_process";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { inject } from "vitest";
import {
  accessLevel,
  type GitlabAdmin,
  type TestProject,
  uniqueName,
} from "../../apps/server/src/test-support/gitlab/fixture.ts";
import {
  type ReceivedWebhook,
  startWebhookReceiver,
} from "../../apps/server/src/test-support/gitlab/webhook-receiver.ts";

export { accessLevel, uniqueName };

const run = promisify(execFile);
const outDir = join(import.meta.dirname, "out");
export const fixtureDir = join(
  import.meta.dirname,
  "../../apps/server/src/test-support/gitlab/fixtures",
);

export type Reply = { status: number; body: unknown };

export function client(token: string) {
  const baseUrl = inject("gitlabUrl");
  return async function call(
    method: string,
    path: string,
    body?: object,
  ): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v4/${path}`, {
      method,
      headers: {
        "PRIVATE-TOKEN": token,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {}
    return { status: response.status, body: parsed };
  };
}

export type Call = ReturnType<typeof client>;

export async function ok<T>(reply: Promise<Reply>): Promise<T> {
  const { status, body } = await reply;
  if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
  return body as T;
}

export async function record(file: string, question: string, data: unknown) {
  await mkdir(outDir, { recursive: true });
  const line = JSON.stringify({ question, data });
  console.log(line);
  await appendFile(join(outDir, `${file}.jsonl`), `${line}\n`);
}

export function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function until<T>(
  probe: () => Promise<T | undefined>,
  timeoutMs = 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("condition not met");
    await wait(500);
  }
}

export type Human = { id: number; username: string; token: string };

export async function createHuman(admin: GitlabAdmin, prefix: string) {
  const username = uniqueName(prefix);
  const user = await admin.api<{ id: number }>("POST", "users", {
    username,
    name: prefix,
    email: `${username}@example.com`,
    password: `Zq9${uniqueName("p")}Wk2!`,
    skip_confirmation: true,
  });
  const token = await admin.api<{ token: string }>(
    "POST",
    `users/${user.id}/impersonation_tokens`,
    {
      name: "spike",
      scopes: ["api"],
      expires_at: new Date(Date.now() + 7 * 86_400_000)
        .toISOString()
        .slice(0, 10),
    },
  );
  return { id: user.id, username, token: token.token } satisfies Human;
}

export async function addMember(
  admin: GitlabAdmin,
  projectId: number,
  userId: number,
  level: number,
) {
  await admin.api("POST", `projects/${projectId}/members`, {
    user_id: userId,
    access_level: level,
  });
}

export type MergeRequest = {
  iid: number;
  sha: string;
  web_url: string;
  diff_refs: { base_sha: string; head_sha: string; start_sha: string } | null;
  merge_status: string;
  detailed_merge_status: string;
  labels: string[];
  reviewers: { id: number; username: string }[];
};

export async function commitFiles(
  call: Call,
  project: TestProject,
  branch: string,
  message: string,
  actions: {
    action: string;
    file_path: string;
    content?: string;
    previous_path?: string;
  }[],
  startBranch?: string,
) {
  return ok<{ id: string }>(
    call("POST", `projects/${project.id}/repository/commits`, {
      branch,
      ...(startBranch ? { start_branch: startBranch } : {}),
      commit_message: message,
      actions,
    }),
  );
}

export async function openMergeRequest(
  call: Call,
  project: TestProject,
  files: Record<string, string>,
  extra: object = {},
) {
  const branch = uniqueName("change");
  await commitFiles(
    call,
    project,
    branch,
    "add files",
    Object.entries(files).map(([path, content]) => ({
      action: "create",
      file_path: path,
      content,
    })),
    project.defaultBranch,
  );
  const mr = await ok<MergeRequest>(
    call("POST", `projects/${project.id}/merge_requests`, {
      source_branch: branch,
      target_branch: project.defaultBranch,
      title: "spike change",
      ...extra,
    }),
  );
  return { branch, mr: await settled(call, project, mr.iid) };
}

export async function settled(call: Call, project: TestProject, iid: number) {
  return until(async () => {
    const mr = await ok<MergeRequest>(
      call("GET", `projects/${project.id}/merge_requests/${iid}`),
    );
    const checking = ["checking", "unchecked", "preparing"].includes(
      mr.detailed_merge_status,
    );
    return mr.diff_refs && !checking ? mr : undefined;
  });
}

export async function railsRunner(script: string) {
  const { stdout } = await run(
    "docker",
    [
      "compose",
      "--profile",
      "gitlab",
      "exec",
      "-T",
      "gitlab",
      "gitlab-rails",
      "runner",
      script,
    ],
    { maxBuffer: 1 << 22 },
  );
  return stdout.trim();
}

export async function gitLsRemote(token: string, path: string) {
  const url = new URL(inject("gitlabUrl"));
  url.username = "oauth2";
  url.password = token;
  url.pathname = `/${path}.git`;
  const { stdout } = await run("git", ["ls-remote", url.toString()]);
  return stdout
    .trim()
    .split("\n")
    .map((line) => line.split("\t"))
    .map(([sha, ref]) => ({ sha, ref }));
}

export type Hooks = Awaited<ReturnType<typeof hookRecorder>>;

export async function hookRecorder(admin: GitlabAdmin, project: TestProject) {
  const receiver = await startWebhookReceiver();
  await admin.api("POST", `projects/${project.id}/hooks`, {
    url: `${receiver.publicUrl}/hook`,
    merge_requests_events: true,
    note_events: true,
    push_events: false,
  });

  function parsed(hook: ReceivedWebhook) {
    return {
      event: hook.headers["x-gitlab-event"] ?? "",
      body: JSON.parse(hook.body) as Payload,
    };
  }

  return {
    async collect(
      done: (hooks: ReturnType<typeof parsed>[]) => boolean,
      quietMs = 3000,
      timeoutMs = 60_000,
    ) {
      const deadline = Date.now() + timeoutMs;
      while (!done(receiver.received.map(parsed)) && Date.now() < deadline) {
        await wait(250);
      }
      await wait(quietMs);
      return receiver.received.splice(0).map(parsed);
    },
    drain: () => receiver.received.splice(0).map(parsed),
    close: receiver.close,
  };
}

// biome-ignore lint/suspicious/noExplicitAny: webhook payloads are untyped JSON read field by field.
export type Payload = Record<string, any>;
export type Delivery = { event: string; body: Payload };

export function summarise(hooks: Delivery[]) {
  return hooks.map(({ event, body }) => ({
    event,
    action: body.object_attributes?.action ?? null,
    noteable_type: body.object_attributes?.noteable_type ?? null,
    system: body.object_attributes?.system ?? null,
    changes: body.changes ? Object.keys(body.changes) : null,
  }));
}

export type Sanitiser = [RegExp | string, string][];

export async function saveFixture(
  name: string,
  delivery: Delivery,
  replacements: Sanitiser,
) {
  let text = JSON.stringify(delivery.body, null, 2);
  for (const [pattern, value] of replacements) {
    text = text.replaceAll(pattern, value);
  }
  const file = join(fixtureDir, `${name}.json`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${text}\n`);
}
