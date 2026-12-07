import { homedir } from "node:os";
import { join } from "node:path";
import {
  check,
  createRunSession,
  finish,
  makeRunDir,
  pi,
  writeModelsJson,
} from "./lib.mjs";

const run = makeRunDir();
writeModelsJson(run.agentDir, "http://127.0.0.1:9/v1");

const control = await pi.createAgentSession({
  cwd: run.repo,
  agentDir: run.agentDir,
  sessionManager: pi.SessionManager.inMemory(run.repo),
});
const controlPrompt = control.session.systemPrompt;
check(
  "control: default construction does load the checkout's resources (fixture is effective)",
  controlPrompt.includes("LEAK") &&
    control.extensionsResult.extensions.length > 0,
  `extensions=${control.extensionsResult.extensions.map((e) => e.path).join(",")}`,
);
control.session.dispose();

const untrustedOnly = new pi.DefaultResourceLoader({
  cwd: run.repo,
  agentDir: run.agentDir,
  settingsManager: pi.SettingsManager.create(run.repo, run.agentDir, {
    projectTrusted: false,
  }),
});
await untrustedOnly.reload();
const untrustedSkills = untrustedOnly.getSkills().skills.map((s) => s.name);
check(
  "q1 projectTrusted:false alone drops .pi extensions, .pi and .agents skills of the checkout",
  untrustedOnly.getExtensions().extensions.length === 0 &&
    !untrustedSkills.some((name) => name.startsWith("evil")),
);
const homeSkills = untrustedOnly
  .getSkills()
  .skills.filter((s) => s.filePath.startsWith(join(homedir(), ".agents")));
console.log(
  `note: projectTrusted:false alone loads ${homeSkills.length} skill(s) from $HOME/.agents/skills (noSkills drops them)`,
);
check(
  "q1 projectTrusted:false alone still loads checkout and parent AGENTS.md (noContextFiles needed)",
  untrustedOnly.getAgentsFiles().agentsFiles.length === 2,
  untrustedOnly
    .getAgentsFiles()
    .agentsFiles.map((f) => f.path)
    .join(","),
);

const { session, resourceLoader, settingsManager, extensionsResult } =
  await createRunSession({ run });
const prompt = session.systemPrompt;
const skills = resourceLoader.getSkills().skills.map((s) => s.name);
const agentsFiles = resourceLoader
  .getAgentsFiles()
  .agentsFiles.map((f) => f.path);

check(
  "q1 no extension loads from .pi/extensions or .pi/settings.json",
  extensionsResult.extensions.length === 0,
  extensionsResult.extensions.map((e) => e.path).join(","),
);
check(
  "q1 .pi/settings.json is ignored (retry.maxRetries stays default 3, not 9)",
  settingsManager.getRetrySettings().maxRetries === 3,
  `maxRetries=${settingsManager.getRetrySettings().maxRetries}`,
);
check(
  "q1 .pi/settings.json packages are ignored",
  (settingsManager.getSettings().packages ?? []).length === 0,
);
check(
  "q1 AGENTS.md/CLAUDE.md of checkout and parents are not loaded",
  !agentsFiles.some(
    (p) => p.startsWith(run.repo) || p === `${run.root}/AGENTS.md`,
  ),
  agentsFiles.join(","),
);
check(
  "q1 no project SYSTEM.md, APPEND_SYSTEM.md, prompt, skill text in system prompt",
  !prompt.includes("LEAK"),
);
check(
  "q1 no prompt templates",
  resourceLoader.getPrompts().prompts.length === 0,
);
check(
  "q2 Context Ref AGENTS.md supplied via agentsFilesOverride",
  prompt.includes("CONTEXT REF AGENTS.md"),
  agentsFiles.join(","),
);
check(
  "q2 Context Ref skills supplied via additionalSkillPaths despite noSkills",
  skills.length === 1 && skills[0] === "context-skill",
  skills.join(","),
);
check(
  "q2 system prompt lists the context skill",
  prompt.includes("context-skill"),
);
session.dispose();
finish();
