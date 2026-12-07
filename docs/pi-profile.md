# Pi Profile

Status: proposed.

The Pi Profile is the operator-managed pi setup every Run uses: installed packages (extensions, skills, prompts), a global `AGENTS.md`, and any files extensions need. It is separate from this service's own config (`docs/config.md`). There is one profile per deployment. Named profiles per Project wait until a real need appears.

## Shape

- Profile content is immutable and identified by a hash of its spec. Every Run records the id.
- pi writes to its agent directory (settings, trust decisions, caches). So each Run gets a throwaway agent directory assembled from the immutable profile content plus files generated for that Run (`settings.json`, `models.json`). Nothing a Run writes survives the Run or changes the profile.
- No credentials inside the profile. Extension config refers to environment variables (`$NAME`). The secrets behind them are mounted only in the runner container; the worker passes the variable names a Run needs, never values.
- Projects cannot name packages. They can only switch an installed capability on or off, within host limits (for example `web.enabled`).

## How the runner constructs pi

Checked against pi's source: the SDK path does not read `defaultProjectTrust`, `createAgentSession` has no trust option, `SettingsManager.create` defaults to a trusted project, and `AGENTS.md`/`CLAUDE.md` load from the working directory and its ancestors regardless of trust. CLI flags such as `--no-approve` do not exist in the SDK. So the runner must set these itself, and #16 verifies them:

- `SettingsManager.create(cwd, agentDir, { projectTrusted: false })`, so a `.pi/` directory in the exported checkout is ignored.
- A `DefaultResourceLoader` with `noContextFiles`, `noSkills` and `noPromptTemplates` on, supplying the Context Ref's `AGENTS.md` and skills through its override options. Project extensions never load.
- `noExtensions` also drops extensions resolved from the agent directory's `packages`, so profile extensions are passed explicitly (`additionalExtensionPaths`) and everything else stays off. #16 confirms this.
- An in-memory session manager. `PI_OFFLINE=1` and `PI_CODING_AGENT_DIR` in the child's environment. `PI_OFFLINE` stops pi.dev version checks and model catalog refreshes; it is not documented to block package installs, so the Run never installs anything.
- An explicit `tools` allowlist. The built-in file tools are replaced by confined ones (ADR 0002). Anything not on the list is inactive, so adding a package never adds tools by accident.
- Per-Run `settings.json` turns off pi's own `retry` (default on, 3 retries) and `cacheWarming` (default `idle`). Retries happen once, at the Run level (`docs/config.md`).

## Operator workflow

The operator installs and updates plugins without changing code or rebuilding the image.

- The spec lists packages with exact pins: `npm:<name>@<version>`, or `git:<url>@<40-character commit sha>`. Git tags are refused because they can move. The builder records each npm package's resolved integrity hash on the first build, and later builds must match it. The CLI also accepts an explicit `--integrity` value to pin at add time.
- The spec lives in PostgreSQL, seeded from a file in host config on first start. v1 changes it through a CLI only (`crunch-it profile add | update | remove | list | show | activate | rollback`), run by an operator with database access. The CLI only writes a spec row with status `pending`; it needs no npm access. There is no HTTP admin endpoint, because it would be a way to install arbitrary code on every worker. If one is added later it listens on a separate internal port with its own strong credential.
- A `builder` role picks up pending specs and builds the profile with `pi install` into a fresh directory, with `npm_config_ignore_scripts=true` set in the build environment and pi's `npmCommand` set to match. On the first build it records each npm package's resolved integrity hash in the spec; later builds must match it. It smoke-tests that pi starts, in a child process with a minimal environment (no `DATABASE_URL`, `PI_OFFLINE=1`), and stores the result as chunked `bytea` in Postgres (`profile_artifact` and its chunks, with `sha256` and size), then sets the spec to `ready`. Maximum tarball and unpacked sizes are enforced. The builder is the only role with egress to npm and GitHub. `activate` switches the active spec only to a `ready` one, and `rollback` re-activates a previous ready spec, whose tarball is kept.
- Workers download the tarball for the active spec before their first Run on it, check its `sha256` and sizes, unpack it into a temporary directory and move that into place atomically, so a worker killed mid-unpack never leaves a half-extracted profile that later Runs trust. The unpacked profile is read-only for the runner's user, because Run directories link to it and a Run must not alter packages that later Runs use. Old specs keep their tarballs for rollback, the last N ready ones (default 10, never the active spec) are retained, and a timer removes unused unpacked directories. New Runs use the new profile; running Runs finish on the old one. A failed build leaves the active profile unchanged.
- In option A the runner shares the worker pod's network, so a Run's egress is limited by the pod's policy and by the runner holding no Forge or database credentials (`docs/deployment-options.md`). Option C narrows the runner to the model endpoint and what a profile package needs.

## Updating pi itself

The runner uses pi's SDK, whose API is versioned. The pi version is pinned in the service's `package.json` and updated with a service release, after CI runs the scenario tests. The operator updates plugins at runtime, not the pi core.

## Risks

- pi extensions run inside the pi process with the same OS permissions. A profile package is trusted code. Review before pinning.
- An extension that talks to the network widens what a prompt-injected Run can exfiltrate. With one profile, the egress allowlist applies to all Runs, whether or not a Project switched the capability on.
- Credentials for non-Forge services that a profile needs, such as a search key, enter the Run's environment. Forge credentials never do (ADR 0002).

## Web research

`pi-web-access` (MIT) registers four tools: `web_search`, `source_check`, `fetch_content` and `get_search_content`. It has no install scripts and pure JS dependencies. Its zero-key default goes through Exa's hosted MCP, so query text leaves the deployment.

- Decision: use the zero-key default. Web tools are installed in the profile but absent from the Run's `tools` allowlist unless the Project's effective config has `web.enabled` and the host allows it. Default is off.
- When enabled, the default allowlist is `web_search` only. `fetch_content` reads arbitrary URLs and the package has no domain filter for it (it has an SSRF guard), so enabling it is a separate host decision and means open egress on port 443. `source_check` and `get_search_content` stay off unless the host lists them.
- The package's `githubClone` feature defaults to on and clones repositories into the temp directory with `git` or `gh`. The profile sets `githubClone.enabled` to false.

## Verified in #16 before #6 relies on it

- `projectTrusted: false` stops project `.pi/` resources from loading and still loads profile packages passed explicitly.
- A start with `PI_OFFLINE=1` and pre-installed packages makes no network calls.
- Where `pi install` writes npm packages under a relocated agent dir, and how to link them into a per-Run directory cheaply.
- Package scripts stay disabled through the build environment.
- `tools` allowlists and per-Run settings behave as above.
- Which switch, if any, turns off pi's update checks and telemetry besides `PI_OFFLINE` and `enableAnalytics: false`.
