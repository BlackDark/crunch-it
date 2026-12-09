# crunch-it

Self-hosted AI code reviewer for merge requests (GitLab first), driven by webhooks, with pi as the review engine.

## Verify

`mise run check` green before every commit: Biome, `tsc --noEmit`, a check that the migrations in `apps/server/drizzle` cover `schema.ts`, and Vitest, including Postgres integration tests. It starts the Postgres container from `compose.yaml`, so Docker must be running. `mise run db:down` stops it.

`mise run test:gitlab`: onboarding and adapter tests against a real GitLab CE container from `compose.yaml` (needs Docker with about 3 GB free memory). Not part of `check`; CI runs it only on the release-please PR and on manual runs, so run it yourself before committing GitLab-facing changes. `mise run test:isolation`: builds the image and checks the runner container's isolation with Docker Compose (`compose.isolation.yaml`). Not part of `check`.

CI time is a cost: after touching `.github/workflows/`, deps or the build, check the run's job timings.
New slow step → cache it (main saves, PRs restore, key on the lockfile), skip it by path, or run jobs in parallel. Pattern: https://github.com/BlackDark/agent-presets/blob/main/snippets/ci.yml

## Stack

Follows https://github.com/BlackDark/agent-presets/blob/main/stack/core.md.
Deviations: PostgreSQL only (several replicas share state).
Own code instead of a library: none.
Size budget: none.

## Map

- `GLOSSARY.md`: domain language. Use its terms.
- `docs/adr/`: decisions that are hard to reverse.
- `docs/backlog.md`: deferred topics with their reason.
- `docs/prior-art.md`: what the PR-Agent fork already solved for GitLab; behavioural spec, not code to port.
- `docs/gitlab-behaviour.md`: what GitLab CE does that the docs do not say, with the tier each behaviour needs. Read it before changing the adapter.
- `docs/testing.md`: which suite covers what, and how to run the GitLab and isolation suites.
- `docs/agents/`: issue tracker, triage labels, domain-doc layout for skills.

## Every change

Same PR, only what the change touches:
- tests for the changed behaviour (unit, Postgres integration, `test:gitlab` for adapter and publishing code)
- docs in `docs/` that describe it
- README when a user-visible feature changes

## Git

- Conventional Commits. One topic per PR.
- Merge: rebase when the commits are logically separate, squash otherwise.
- PR already merged → branch anew from `origin/main`, open a new PR.
- Force-push: `--force-with-lease` on own branches only.
- Releases: release-please opens a release PR from Conventional Commits; merging it tags `vX.Y.Z` and publishes the image to GHCR (`.github/workflows/release.yml`). `feat` and `fix` types reach the changelog.
- CodeQL (`.github/workflows/codeql.yml`) is its own workflow, not part of the `check` gate; alerts land in the Security tab.

## Boundaries

- `sudo`, system packages, global installs: the user runs them; ask with what and why.
- Running user processes stay up; test on other ports.
- Language: code, comments, docs, commits in English.

## Gotchas

- All worktrees share the compose project name and port 58080 for GitLab, so two `mise run test:gitlab` runs delete each other's container. Use `COMPOSE_PROJECT_NAME` and a port override for a second run.
- The test Postgres runs on tmpfs. A leaked test database fills it ("No space left on device"); tests drop their database on finish and `globalSetup` sweeps old ones. Restart the container if it still fills.
- Never pass the shared `sql` client to `drizzle()` in a long-running role: drizzle rewrites the client's JSON serializers and `sql.json` breaks. Give drizzle its own client.
- The engine's file tools need `rg` and `fd` on the PATH; mise pins them for local runs and CI, the image installs them.
- Run Vitest as `bun --bun vitest`: its bin starts with `#!/usr/bin/env node`, so `bun run vitest` without `--bun` tests on Node.
