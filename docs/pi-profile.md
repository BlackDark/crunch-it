# Pi Profile

Status: proposed.

The Pi Profile is the operator-managed pi setup every Run uses: installed packages (extensions, skills, prompts), a global `AGENTS.md`, and any files extensions need. It is separate from this service's own config (`docs/config.md`). There is one profile per deployment. Named profiles per Project wait until a real need appears.

## Shape

- Profile content is immutable and identified by a hash of its spec. Every Run records the id.
- pi writes to its agent directory (settings, trust decisions, caches). So each Run gets a throwaway agent directory assembled from the immutable profile content plus files generated for that Run (`settings.json`, `models.json`). Nothing a Run writes survives the Run or changes the profile.
- No credentials inside the profile. Extension config refers to environment variables (`$NAME`). The secrets behind them are mounted only in the runner container; the worker passes the variable names a Run needs, never values.
- Projects cannot name packages. They can only switch an installed capability on or off, within host limits (for example `web.enabled`).

## How the runner constructs pi

pi's SDK trusts the project by default and loads `AGENTS.md` and `CLAUDE.md` from the working directory and every parent, whatever the trust setting. CLI flags such as `--no-approve` do not exist in the SDK. The runner therefore builds every loader itself. This construction was checked against pi 1.8.0 in #16 (`spikes/pi/lib.mjs`, `createRunSession`) and is what the engine builds (`apps/server/src/engine/engine.ts`):

```js
const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
const resourceLoader = new DefaultResourceLoader({
  cwd, // the Run's repo/
  agentDir, // the Run's agent/
  settingsManager,
  noExtensions: true,
  additionalExtensionPaths: profilePackageDirs, // e.g. <profile>/npm/node_modules/<name>
  noSkills: true,
  additionalSkillPaths: [join(contextDir, "skills")],
  noPromptTemplates: true,
  noThemes: true,
  noContextFiles: true,
  agentsFilesOverride: () => ({ agentsFiles: [contextAgentsMd /*, profile AGENTS.md */] }),
});
await resourceLoader.reload();
const modelRuntime = await ModelRuntime.create({
  authPath: join(agentDir, "auth.json"),
  modelsPath: join(agentDir, "models.json"),
});
const { session } = await createAgentSession({
  cwd,
  agentDir,
  model: modelRuntime.getModel(provider, modelId),
  modelRuntime,
  settingsManager,
  resourceLoader,
  sessionManager: SessionManager.inMemory(cwd),
  tools: allowlist,
  customTools,
});
```

- `projectTrusted: false` keeps out the checkout's `.pi/settings.json`, `.pi/extensions`, `.pi/skills`, `.agents/skills`, `.pi/prompts`, `.pi/SYSTEM.md` and `.pi/APPEND_SYSTEM.md`. On its own it still loads `AGENTS.md` from the checkout and its parents, and skills from `$HOME/.agents/skills`. `noContextFiles` and `noSkills` close those, and the runner's child also gets a `HOME` inside the Run directory.
- `noContextFiles` also drops `AGENTS.md` in the agent directory. The profile's global `AGENTS.md` therefore goes into `agentsFilesOverride` next to the Context Ref's. `SYSTEM.md` and `APPEND_SYSTEM.md` in the agent directory still load; the Run's `agent/` holds neither.
- `noExtensions` and `noSkills` also drop the extensions and skills of packages listed in `settings.json`. `additionalExtensionPaths` with a package directory loads that package's extensions and its skills, despite `noSkills`. Profile packages can therefore be passed by path straight from the read-only profile mount, with no `packages` in the Run's `settings.json` and no link in `agent/`. Linking `agent/npm` to the profile, as Shape describes, also works (see Package builds), but its packages stay unloaded under `noExtensions` and `noSkills` and still have to be passed by path. The engine passes them by path and links nothing into `agent/`.
- Skill roots for the confined `read` tool come from `resourceLoader.getSkills().skills[].baseDir`: one directory per skill (`<package>/skills/<name>`), as given, so the runner compares real paths.
- pi's skill loader follows symlinks. The engine therefore passes `additionalSkillPaths` one skill directory at a time, and only directories under `context/skills/` with no symlink anywhere inside. It reads `AGENTS.md` from `context/` only when it is a regular file. The worker's export already drops every symlink in `context/`; this second check covers a Run directory that some other path prepared.
- The `tools` allowlist is the whole tool set: the model request declares only those tools, a call to any other registered tool fails with `Tool <name> not found`, and `setActiveTools` from an extension cannot widen it. pi's built-in `read`, `grep`, `find` and `ls` read `/etc/passwd`, `../` and symlinks out of the checkout, so the confined replacements (ADR 0002) are required.
- Per-Run `settings.json` with `retry.enabled: false` sends a failed request once instead of retrying it (default: 3 retries), and `cacheWarming: "off"` stops the re-send that the default `idle` mode makes before the prompt cache expires.
- `models.json` resolves `apiKey: "$NAME"` from the environment, and pi writes the key nowhere in the Run directory. pi does create `auth.json` and `models-store.json` in `agent/`, without secrets. So `agent/` stays in the Run directory; it does not need a runner-private tmpfs.
- Usage arrives on every `message_end` event of an assistant message as `usage`: `input` (uncached prompt tokens), `output`, `cacheRead` (the provider's `prompt_tokens_details.cached_tokens`, `prompt_cache_hit_tokens` or `cached_tokens`), `cacheWrite`, `reasoning`, `totalTokens`, and `cost` in USD from `models.json` prices. The runner's `usage` event maps `cacheRead` to cached tokens and keeps `input` uncached, and drops pi's `cost`: the worker prices each call from the host's price table (`docs/config.md`).

## Operator workflow

The operator installs and updates plugins without changing code or rebuilding the image.

- The spec lists packages with exact pins: `npm:<name>@<version>`, or `git:<url>@<40-character commit sha>`. Git tags are refused because they can move. The builder records each npm package's resolved integrity hash on the first build, and later builds must match it. The CLI also accepts an explicit `--integrity` value to pin at add time.
- The spec lives in PostgreSQL, seeded from a file in host config on first start. v1 changes it through a CLI only (`crunch-it profile add | update | remove | list | show | activate | rollback`), run by an operator with database access. The CLI only writes a spec row with status `pending`; it needs no npm access. There is no HTTP admin endpoint, because it would be a way to install arbitrary code on every worker. If one is added later it listens on a separate internal port with its own strong credential.
- A `builder` role picks up pending specs and builds the profile with `pi install` into a fresh directory, with `npm_config_ignore_scripts=true` set in the build environment and pi's `npmCommand` set to match. On the first build it records each npm package's resolved integrity hash in the spec; later builds must match it. It smoke-tests that pi starts, in a child process with a minimal environment (no `DATABASE_URL`, `PI_OFFLINE=1`), and stores the result as chunked `bytea` in Postgres (`profile_artifact` and its chunks, with `sha256` and size), then sets the spec to `ready`. Maximum tarball and unpacked sizes are enforced. The builder is the only role with egress to npm and GitHub. `activate` switches the active spec only to a `ready` one, and `rollback` re-activates a previous ready spec, whose tarball is kept.
- Workers download the tarball for the active spec before their first Run on it, check its `sha256` and sizes, unpack it into a temporary directory and move that into place atomically, so a worker killed mid-unpack never leaves a half-extracted profile that later Runs trust. The unpacked profile is read-only for the runner's user, because Run directories link to it and a Run must not alter packages that later Runs use. Old specs keep their tarballs for rollback, the last N ready ones (default 10, never the active spec) are retained, and a timer removes unused unpacked directories. New Runs use the new profile; running Runs finish on the old one. A failed build leaves the active profile unchanged.
- In option A the runner shares the worker pod's network, so a Run's egress is limited by the pod's policy and by the runner holding no Forge or database credentials (`docs/deployment-options.md`). Option C narrows the runner to the model endpoint and what a profile package needs.

## Updating pi itself

The runner uses pi's SDK, whose API is versioned. The pi version is pinned in the service's `package.json` (`@earendil-works/pi-coding-agent` 1.8.0 in `apps/server`) and updated with a service release, after CI runs the scenario tests. The operator updates plugins at runtime, not the pi core.

## Risks

- pi extensions run inside the pi process with the same OS permissions. A profile package is trusted code. Review before pinning.
- An extension that talks to the network widens what a prompt-injected Run can exfiltrate. With one profile, the egress allowlist applies to all Runs, whether or not a Project switched the capability on.
- Credentials for non-Forge services that a profile needs, such as a search key, enter the Run's environment. Forge credentials never do (ADR 0002).

## Web research

`pi-web-access` (MIT) registers four tools: `web_search`, `source_check`, `fetch_content` and `get_search_content`. It has no install scripts and pure JS dependencies. Its zero-key default goes through Exa's hosted MCP, so query text leaves the deployment.

- Decision: use the zero-key default. Web tools are installed in the profile but absent from the Run's `tools` allowlist unless the Project's effective config has `web.enabled` and the host allows it. Default is off.
- When enabled, the default allowlist is `web_search` only. `fetch_content` reads arbitrary URLs and the package has no domain filter for it (it has an SSRF guard), so enabling it is a separate host decision and means open egress on port 443. `source_check` and `get_search_content` stay off unless the host lists them.
- The package's `githubClone` feature defaults to on and clones repositories into the temp directory with `git` or `gh`. The profile sets `githubClone.enabled` to false.

## Network at start

The SDK path makes no network call on start: no version check, no model catalog refresh, no analytics. Run under Node's permission model with network denied and every socket, DNS lookup and child process logged, the construction above loaded a pre-installed profile package with no attempt at all, with or without `PI_OFFLINE` (`spikes/pi/q05-q10-offline.mjs`).

`PI_OFFLINE=1` still matters. A package listed in `settings.json` but missing on disk makes pi run `npm install` during `reload()`. With `PI_OFFLINE=1` it skips the install and only runs `npm root -g` to look for a legacy global install. pi's `grep` and `find` also download ripgrep and fd on first use when they are missing, unless `PI_OFFLINE` is set. That matters only where pi's own `grep` and `find` run, which ADR 0002 replaces in the Run.

The version check, catalog refresh and package update check live in interactive mode only, and `PI_OFFLINE` turns all three off. `PI_SKIP_VERSION_CHECK` turns off only the version check and is an environment variable, not a setting. `enableAnalytics` (default `false`) is read only by the experimental first-run setup. No other setting exists for update checks or telemetry.

## Package builds

`pi install npm:<name>@<version>` with a relocated `PI_CODING_AGENT_DIR` writes the package to `<agentDir>/npm/node_modules/<name>` and adds the source to `<agentDir>/settings.json` `packages`. Either `npm_config_ignore_scripts=true` in the environment or `npmCommand: ["npm", "--ignore-scripts"]` in that `settings.json` keeps install scripts from running; the builder sets both. A Run directory that does want `settings.json` packages can symlink `agent/npm` to the profile's `npm/`, and pi resolves the packages through the link, and loads them when `noExtensions` and `noSkills` are off.
