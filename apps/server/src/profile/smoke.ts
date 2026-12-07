import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  DefaultPackageManager,
  DefaultResourceLoader,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

/**
 * The builder's smoke test, run in a child with a minimal environment: finds
 * each installed package and loads it the way a Run does. Prints the package
 * directories relative to the profile.
 */
const [profileDir = "", sources = "[]"] = process.argv.slice(2);
const cwd = mkdtempSync(join(tmpdir(), "smoke-cwd-"));
const agentDir = mkdtempSync(join(tmpdir(), "smoke-agent-"));
const packages = new DefaultPackageManager({
  cwd,
  agentDir: profileDir,
  settingsManager: SettingsManager.create(cwd, profileDir, {
    projectTrusted: false,
  }),
});
const packageDirs = (JSON.parse(sources) as string[]).map((source) => {
  const dir = packages.getInstalledPath(source, "user");
  if (dir === undefined) throw new Error(`${source} is not installed`);
  return dir;
});
const settingsManager = SettingsManager.create(cwd, agentDir, {
  projectTrusted: false,
});
const loader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager,
  noExtensions: true,
  additionalExtensionPaths: packageDirs,
  noSkills: true,
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
});
await loader.reload();
const { errors } = loader.getExtensions();
if (errors.length > 0) {
  console.error(errors.map((e) => `${e.path}: ${e.error}`).join("\n"));
  process.exit(1);
}
console.log(
  JSON.stringify(packageDirs.map((dir) => relative(profileDir, dir))),
);
