import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  check,
  createRunSession,
  finish,
  makeRunDir,
  pi,
  piInstall,
  startFixtureRegistry,
  write,
  writeModelsJson,
} from "./lib.mjs";

const registry = await startFixtureRegistry();
const source = `npm:${registry.name}@${registry.version}`;
const control = await piInstall(registry);
check(
  "q7 control: without either switch the postinstall script runs",
  control.status === 0 && control.scriptsRan,
);

const envOnly = await piInstall(registry, {
  env: { npm_config_ignore_scripts: "true" },
});
check(
  "q7 npm_config_ignore_scripts=true keeps the postinstall script off",
  envOnly.status === 0 && !envOnly.scriptsRan,
);

const commandOnly = await piInstall(registry, {
  settings: { npmCommand: ["npm", "--ignore-scripts"] },
});
check(
  'q7 npmCommand ["npm","--ignore-scripts"] keeps the postinstall script off',
  commandOnly.status === 0 && !commandOnly.scriptsRan,
);

const profile = await piInstall(registry, {
  env: { npm_config_ignore_scripts: "true" },
  settings: { npmCommand: ["npm", "--ignore-scripts"] },
});
const installed = join(profile.agentDir, "npm", "node_modules", registry.name);
check(
  "q6 pi install puts npm packages in <PI_CODING_AGENT_DIR>/npm/node_modules/<name>",
  existsSync(join(installed, "package.json")),
  installed,
);
const profileSettings = JSON.parse(
  readFileSync(join(profile.agentDir, "settings.json"), "utf8"),
);
check(
  "q6 pi install records the source in <agentDir>/settings.json packages",
  profileSettings.packages?.includes(source),
  JSON.stringify(profileSettings),
);

const linked = makeRunDir();
writeModelsJson(linked.agentDir, "http://127.0.0.1:9/v1");
write(
  join(linked.agentDir, "settings.json"),
  JSON.stringify({ packages: [source] }),
);
symlinkSync(join(profile.agentDir, "npm"), join(linked.agentDir, "npm"));
process.env.PI_OFFLINE = "1";
const linkedLoader = new pi.DefaultResourceLoader({
  cwd: linked.repo,
  agentDir: linked.agentDir,
  settingsManager: pi.SettingsManager.create(linked.repo, linked.agentDir, {
    projectTrusted: false,
  }),
  noContextFiles: true,
});
await linkedLoader.reload();
const linkedTools = linkedLoader
  .getExtensions()
  .extensions.flatMap((e) => [...e.tools.keys()]);
check(
  "q6 a symlinked agent/npm resolves the profile package from settings packages",
  linkedTools.includes("profile_tool"),
  linkedTools.join(","),
);
const skillRoots = linkedLoader
  .getSkills()
  .skills.filter((s) => s.name === "profile-skill")
  .map(
    (s) =>
      `${s.filePath} (baseDir ${s.baseDir}, sourceInfo.baseDir ${s.sourceInfo?.baseDir})`,
  );
console.log(
  `q6 skill roots reported for the package: ${skillRoots.join("; ")}`,
);

const withSettingsPackages = await createRunSession({ run: linked });
const tools3a = withSettingsPackages.extensionsResult.extensions.flatMap(
  (e) => [...e.tools.keys()],
);
check(
  "q3 noExtensions drops extensions of settings packages",
  !tools3a.includes("profile_tool"),
  tools3a.join(","),
);
const skills3a = withSettingsPackages.resourceLoader
  .getSkills()
  .skills.map((s) => s.name);
check(
  "q3 noSkills drops skills of settings packages",
  !skills3a.includes("profile-skill"),
  skills3a.join(","),
);
withSettingsPackages.session.dispose();

const run = makeRunDir();
writeModelsJson(run.agentDir, "http://127.0.0.1:9/v1");
const explicit = await createRunSession({
  run,
  profileExtensionPaths: [installed],
});
const tools3b = explicit.extensionsResult.extensions.flatMap((e) => [
  ...e.tools.keys(),
]);
const skills3b = explicit.resourceLoader.getSkills().skills;
check(
  "q3 additionalExtensionPaths=[package dir] loads the package extension with noExtensions",
  tools3b.includes("profile_tool"),
  tools3b.join(","),
);
check(
  "q3 additionalExtensionPaths=[package dir] also loads the package skills with noSkills",
  skills3b.some((s) => s.name === "profile-skill"),
  skills3b.map((s) => `${s.name}@${s.baseDir}`).join(","),
);
check(
  "q3 the explicit run needs no agent/npm link",
  !existsSync(join(run.agentDir, "npm")),
);
check(
  "q3 errors",
  explicit.extensionsResult.errors.length === 0,
  JSON.stringify(explicit.extensionsResult.errors),
);
explicit.session.dispose();

await registry.close();
finish();
