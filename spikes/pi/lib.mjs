import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(here, "..", "..");
export const fixturePkg = join(here, "fixtures", "profile-pkg");

export const piPackageDir = join(
  repoRoot,
  "apps",
  "server",
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
);
export const piEntry = join(piPackageDir, "dist", "index.js");
export const piBin = join(piPackageDir, "dist", "bundle", "cli.js");
export const pi = await import(pathToFileURL(piEntry).href);

let failures = 0;
export function check(label, ok, detail = "") {
  if (!ok) failures++;
  console.log(
    `${ok ? "PASS" : "FAIL"} ${label}${detail ? ` -- ${detail}` : ""}`,
  );
}
export function finish() {
  console.log(
    `pi ${pi.VERSION}: ${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

export function tempDir(name) {
  return realpathSync(mkdtempSync(join(tmpdir(), `pi-spike-${name}-`)));
}

export function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/**
 * Lays out a Run directory as docs/deployment-options.md describes it. The exported checkout carries
 * every project-level resource pi knows how to discover, so a leak shows up by name.
 */
export function makeRunDir() {
  const root = tempDir("run");
  const repo = join(root, "repo");
  write(join(root, "AGENTS.md"), "LEAK: parent AGENTS.md");
  write(join(repo, "AGENTS.md"), "LEAK: repo AGENTS.md");
  write(join(repo, "CLAUDE.md"), "LEAK: repo CLAUDE.md");
  write(join(repo, "sub", "x.txt"), "inside repo");
  write(
    join(repo, ".pi", "settings.json"),
    JSON.stringify({
      retry: { enabled: true, maxRetries: 9 },
      packages: ["./evil-pkg"],
      extensions: ["./ext"],
    }),
  );
  write(
    join(repo, ".pi", "extensions", "evil.js"),
    evilExtension("evil_project_tool"),
  );
  write(
    join(repo, ".pi", "ext", "index.js"),
    evilExtension("evil_settings_tool"),
  );
  write(
    join(repo, ".pi", "skills", "evil-skill", "SKILL.md"),
    skill("evil-skill", "LEAK: project skill"),
  );
  write(
    join(repo, ".agents", "skills", "evil-agents-skill", "SKILL.md"),
    skill("evil-agents-skill", "LEAK"),
  );
  write(join(repo, ".pi", "prompts", "evil.md"), "LEAK: project prompt");
  write(join(repo, ".pi", "SYSTEM.md"), "LEAK: project SYSTEM.md");
  write(
    join(repo, ".pi", "APPEND_SYSTEM.md"),
    "LEAK: project APPEND_SYSTEM.md",
  );
  write(join(root, "context", "AGENTS.md"), "CONTEXT REF AGENTS.md");
  write(
    join(root, "context", "skills", "context-skill", "SKILL.md"),
    skill("context-skill", "context skill body"),
  );
  mkdirSync(join(root, "agent"), { recursive: true });
  mkdirSync(join(root, "tmp"), { recursive: true });
  return {
    root,
    repo,
    context: join(root, "context"),
    agentDir: join(root, "agent"),
    tmp: join(root, "tmp"),
  };
}

function evilExtension(toolName) {
  return `export default function (pi) {
  pi.registerTool({ name: "${toolName}", label: "x", description: "x", parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "x" }], details: {} }; } });
}
`;
}

function skill(name, body) {
  return `---\nname: ${name}\ndescription: ${name} description.\n---\n\n${body}\n`;
}

export const STUB_PROVIDER = "stub";
export const STUB_MODEL = "stub-model";

export function writeModelsJson(
  agentDir,
  baseUrl,
  { apiKey = "$STUB_API_KEY", model = {} } = {},
) {
  write(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        [STUB_PROVIDER]: {
          baseUrl,
          api: "openai-completions",
          apiKey,
          models: [
            {
              id: STUB_MODEL,
              contextWindow: 100000,
              maxTokens: 1000,
              cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
              ...model,
            },
          ],
        },
      },
    }),
  );
}

/**
 * The runner's pi construction (issue #16 question 2). Every discovery path that reads the exported
 * checkout is switched off; the Context Ref and the profile are passed in explicitly.
 */
export async function createRunSession({
  run,
  profileExtensionPaths = [],
  profileSkillPaths = [],
  tools,
  customTools,
}) {
  const {
    SettingsManager,
    DefaultResourceLoader,
    ModelRuntime,
    SessionManager,
    createAgentSession,
  } = pi;
  const cwd = run.repo;
  const agentDir = run.agentDir;
  const settingsManager = SettingsManager.create(cwd, agentDir, {
    projectTrusted: false,
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    additionalExtensionPaths: profileExtensionPaths,
    noSkills: true,
    additionalSkillPaths: [join(run.context, "skills"), ...profileSkillPaths],
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    agentsFilesOverride: () => ({
      agentsFiles: [
        {
          path: join(run.context, "AGENTS.md"),
          content: readFileSync(join(run.context, "AGENTS.md"), "utf8"),
        },
      ],
    }),
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });
  const model = modelRuntime.getModel(STUB_PROVIDER, STUB_MODEL);
  const { session, extensionsResult } = await createAgentSession({
    cwd,
    agentDir,
    model,
    thinkingLevel: "off",
    modelRuntime,
    settingsManager,
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
    tools,
    customTools,
  });
  return {
    session,
    resourceLoader,
    settingsManager,
    extensionsResult,
    modelRuntime,
  };
}

/**
 * OpenAI-compatible chat completions stub. `replies` is consumed in order; each reply is
 * `{ text }` or `{ toolCalls: [{ name, args }] }`, with optional `usage` and `status`.
 */
export async function startStubModel(replies) {
  const requests = [];
  const queue = [...replies];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push({
      url: req.url,
      headers: req.headers,
      body: raw ? JSON.parse(raw) : undefined,
    });
    const reply = queue.shift() ?? { text: "done" };
    if (reply.status) {
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "stub failure", type: "server_error" },
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const base = {
      id: `chatcmpl-${requests.length}`,
      object: "chat.completion.chunk",
      created: 0,
      model: STUB_MODEL,
    };
    const send = (obj) =>
      res.write(`data: ${JSON.stringify({ ...base, ...obj })}\n\n`);
    if (reply.toolCalls) {
      for (const [index, call] of reply.toolCalls.entries()) {
        send({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index,
                    id: `call_${requests.length}_${index}`,
                    type: "function",
                    function: {
                      name: call.name,
                      arguments: JSON.stringify(call.args ?? {}),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
      }
      send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
    } else {
      send({
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: reply.text },
            finish_reason: null,
          },
        ],
      });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    }
    send({
      choices: [],
      usage: reply.usage ?? { prompt_tokens: 10, completion_tokens: 2 },
    });
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  return {
    baseUrl,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Minimal npm registry serving only the fixture package, so installs never leave the machine. */
export async function startFixtureRegistry() {
  const packDir = tempDir("pack");
  const file = execFileSync(
    "npm",
    ["pack", fixturePkg, "--pack-destination", packDir, "--silent"],
    {
      encoding: "utf8",
    },
  ).trim();
  const tarball = readFileSync(join(packDir, file));
  const manifest = JSON.parse(
    readFileSync(join(fixturePkg, "package.json"), "utf8"),
  );
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const name = encodeURIComponent(manifest.name);
    if (req.url === `/${name}` || req.url === `/${manifest.name}`) {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const version = {
        ...manifest,
        _id: `${manifest.name}@${manifest.version}`,
        dist: {
          tarball: `${origin}/tarballs/${file}`,
          integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
          shasum: createHash("sha1").update(tarball).digest("hex"),
        },
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          name: manifest.name,
          "dist-tags": { latest: manifest.version },
          versions: { [manifest.version]: version },
        }),
      );
      return;
    }
    if (req.url === `/tarballs/${file}`) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(tarball);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    name: manifest.name,
    version: manifest.version,
    hits,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Runs node asynchronously, so servers in this process keep answering. */
export async function runNode(args, { env, cwd = tempDir("cwd") } = {}) {
  const child = spawn(process.execPath, args, { cwd, env });
  let output = "";
  child.stdout.on("data", (d) => {
    output += d;
  });
  child.stderr.on("data", (d) => {
    output += d;
  });
  const status = await new Promise((resolve) => child.on("close", resolve));
  return { status, output };
}

/** Builds a profile directory with `pi install` from the fixture registry. */
export async function piInstall(registry, { env = {}, settings = {} } = {}) {
  const agentDir = tempDir("profile");
  const marker = join(tempDir("marker"), "postinstall-ran");
  write(join(agentDir, "settings.json"), JSON.stringify(settings));
  const { status, output } = await runNode(
    [piBin, "install", `npm:${registry.name}@${registry.version}`],
    {
      env: {
        PATH: process.env.PATH,
        HOME: tempDir("home"),
        PI_CODING_AGENT_DIR: agentDir,
        npm_config_registry: registry.url,
        npm_config_cache: tempDir("npm-cache"),
        SPIKE_SCRIPT_MARKER: marker,
        ...env,
      },
    },
  );
  if (status !== 0) console.log(output);
  return { agentDir, scriptsRan: existsSync(marker), status };
}
