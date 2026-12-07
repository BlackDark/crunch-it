import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  check,
  finish,
  here,
  makeRunDir,
  piInstall,
  runNode,
  startFixtureRegistry,
  tempDir,
  write,
  writeModelsJson,
} from "./lib.mjs";

const PROBE = "127.0.0.1:59999";
// Local, no network access; pi looks up the legacy global npm root when a user package is missing.
const HARMLESS = new Set(["npm root -g"]);
const registry = await startFixtureRegistry();
const source = `npm:${registry.name}@${registry.version}`;
const profile = await piInstall(registry, {
  env: { npm_config_ignore_scripts: "true" },
});
await registry.close();
const installed = join(profile.agentDir, "npm", "node_modules", registry.name);

async function underNetworkDeny(args, { offline, agentDir, input }) {
  const netLog = join(tempDir("netlog"), "net.log");
  writeFileSync(netLog, "");
  const env = {
    PATH: process.env.PATH,
    HOME: tempDir("home"),
    TMPDIR: tempDir("tmp"),
    PI_CODING_AGENT_DIR: agentDir,
    NET_LOG: netLog,
    ...(offline ? { PI_OFFLINE: "1" } : {}),
    ...(input ? { SPIKE_INPUT: JSON.stringify(input) } : {}),
  };
  const permission = [
    "--permission",
    "--allow-fs-read=*",
    "--allow-fs-write=*",
    "--allow-child-process",
    "--allow-worker",
  ];
  const { status, output } = await runNode(
    [...permission, "--import", join(here, "net-log.mjs"), ...args],
    { env },
  );
  const raw = readFileSync(netLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const attempts = raw.filter(
    (a) => a.detail !== PROBE && !HARMLESS.has(a.detail),
  );
  return { status, output, attempts, raw };
}

function runInput(run) {
  return { run, tools: ["read"] };
}

const explicit = makeRunDir();
writeModelsJson(explicit.agentDir, "http://127.0.0.1:9/v1");
const a = await underNetworkDeny([join(here, "start-run-child.mjs")], {
  offline: true,
  agentDir: explicit.agentDir,
  input: { ...runInput(explicit), profileExtensionPaths: [installed] },
});
const aResult = JSON.parse(a.output.trim().split("\n").at(-1) ?? "{}");
check(
  "q5 the logger sees the probe fetch",
  a.raw.some((x) => x.detail === PROBE),
);
check(
  "q5 network deny is active in the child",
  aResult.probe?.includes("restricted") ||
    aResult.probe?.includes("--allow-net"),
  aResult.probe,
);
check(
  "q5 runner construction starts offline with the profile package loaded",
  aResult.tools?.includes("profile_tool"),
  a.output.slice(-300),
);
check(
  "q5 runner construction attempts no socket, DNS lookup or child process",
  a.raw.every((x) => x.detail === PROBE),
  JSON.stringify(a.raw),
);

const linked = makeRunDir();
writeModelsJson(linked.agentDir, "http://127.0.0.1:9/v1");
write(
  join(linked.agentDir, "settings.json"),
  JSON.stringify({ packages: [source] }),
);
symlinkSync(join(profile.agentDir, "npm"), join(linked.agentDir, "npm"));
const b = await underNetworkDeny([join(here, "start-run-child.mjs")], {
  offline: true,
  agentDir: linked.agentDir,
  input: runInput(linked),
});
check(
  "q5 settings packages via a linked agent/npm: no attempts offline",
  b.status === 0 && b.attempts.length === 0,
  JSON.stringify(b.attempts) + b.output.slice(-200),
);

const missing = makeRunDir();
writeModelsJson(missing.agentDir, "http://127.0.0.1:9/v1");
write(
  join(missing.agentDir, "settings.json"),
  JSON.stringify({ packages: ["npm:crunch-spike-not-installed@1.0.0"] }),
);
const c = await underNetworkDeny([join(here, "start-run-child.mjs")], {
  offline: false,
  agentDir: missing.agentDir,
  input: runInput(missing),
});
check(
  "q5 control: a missing settings package without PI_OFFLINE makes pi run npm install",
  c.attempts.some((x) => x.kind === "spawn" && x.detail.includes("install")),
  JSON.stringify(c.attempts),
);
const d = await underNetworkDeny([join(here, "start-run-child.mjs")], {
  offline: true,
  agentDir: missing.agentDir,
  input: runInput(missing),
});
check(
  "q5 the same missing package with PI_OFFLINE=1: no attempts",
  d.attempts.length === 0,
  JSON.stringify(d.attempts),
);
console.log(
  `q5 note: with PI_OFFLINE=1 a missing user package still spawns: ${JSON.stringify(d.raw.filter((x) => x.kind === "spawn"))}`,
);

const online = await underNetworkDeny([join(here, "start-run-child.mjs")], {
  offline: false,
  agentDir: explicit.agentDir,
  input: { ...runInput(explicit), profileExtensionPaths: [installed] },
});
check(
  "q10 the SDK construction without PI_OFFLINE attempts nothing either (checks live in interactive mode)",
  online.status === 0 && online.raw.every((x) => x.detail === PROBE),
  JSON.stringify(online.raw),
);

finish();
