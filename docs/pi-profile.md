# Pi Profile

Status: proposed.

The Pi Profile is the operator-managed pi setup every Run uses: installed packages (extensions, skills, prompts), a global `AGENTS.md`, and any files extensions need. It is separate from this service's own config (`docs/config.md`). There is one profile per deployment. Named profiles per Project wait until a real need appears.

## Shape

- Profile content is immutable and identified by a hash of its spec. Every Run records the id.
- pi writes to its agent directory (settings, trust decisions, caches). So each Run gets a throwaway agent directory assembled from the immutable profile content plus files generated for that Run (`settings.json`, `models.json`). Nothing a Run writes survives the Run or changes the profile.
- No credentials inside the profile. Extension config refers to environment variables (`$NAME`), which the worker sets per Run.
- Each Run points pi at its directory with `PI_CODING_AGENT_DIR` (or `--agent-dir`) and runs with `--offline`, `defaultProjectTrust: "never"` and `--no-approve`.
- pi's docs warn that mounting `~/.pi/agent` exposes credentials, settings, extensions and sessions. The profile is purpose-built and holds none of that.
- Projects cannot name packages. They can only switch an installed capability on or off, within host limits (for example `web.enabled`).

## Operator workflow

The operator installs and updates plugins without changing code or rebuilding the image.

- The spec lists packages with exact pins: `npm:<name>@<version>` or `git:<url>@<sha-or-tag>`. pi treats versioned npm specs and git tags and commits as pinned.
- The spec lives in PostgreSQL, seeded from a file in host config on first start. An admin command or API (host-level auth) changes it: add, update, remove, list, roll back. Every change keeps the previous spec.
- Each pod builds the profile for a new spec id into its local cache with `pi install`, with package scripts disabled through pi's `npmCommand` setting, then smoke-tests that pi starts. It does this in the background as soon as the spec changes. Runs start only on a built profile. A failed build keeps the old profile active.
- New Runs use the new profile. Running Runs finish on the old one.
- Install-time network access (npm, GitHub) belongs to the build step. Runs themselves run offline.

## Updating pi itself

The runner uses pi's SDK, whose API is versioned. The pi version is pinned in the service's `package.json` and updated with a service release, after CI runs the scenario tests. The operator updates plugins at runtime, not the pi core.

## Risks

- pi extensions run inside the pi process with the same OS permissions. A profile package is trusted code. Review before pinning.
- An extension that talks to the network widens what a prompt-injected Run can exfiltrate. With one profile, the egress allowlist applies to all Runs, whether or not a Project switched the capability on.
- Credentials for non-Forge services that a profile needs, such as a search API key, enter the Run's environment. Forge credentials never do (ADR 0002).

## Web research

`pi-web-access` (MIT, `pi install npm:pi-web-access`) gives `web_search` and `fetch_content`. Per its `package.json` it has no install scripts and pure JS dependencies. Its zero-key default goes through Exa's hosted MCP, so query text leaves the deployment. Decision: use the zero-key default. Web tools are installed in the profile, but each Run excludes them unless the Project's effective config has `web.enabled` set, and the host decides whether Projects may set it. Default is off.

## Unverified; check in a spike

- A pi start with `--offline` and pre-installed packages makes no network calls.
- Where `pi install` writes npm packages under a relocated agent dir, and how to link them into a per-Run directory cheaply.
- Whether package scripts really stay disabled through `npmCommand`.
- Which switch, if any, turns off pi's update checks and telemetry besides `--offline` and `enableAnalytics: false`.
- Whether pi can exclude an extension's tools per Run with `excludeTools`.
