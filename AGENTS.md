# crunch-it

Self-hosted AI code reviewer for merge requests (GitLab first), driven by webhooks, with pi as the review engine.

## Verify

`mise run check` green before every commit: Biome, `tsc --noEmit`, migrations in `apps/server/drizzle` cover `schema.ts`, Vitest with Postgres integration tests (starts Postgres from `compose.yaml`; needs Docker; `mise run db:down` stops it).

Slow suites, not part of `check` and not run locally by default:
- `mise run test:gitlab`: real GitLab CE (about 3 GB memory). Runs on the release-please PR, which cannot merge without it. Trigger it on a PR (`workflow_dispatch` on the branch) only when the change alters what is sent to or read from GitLab: API calls, payload shapes, permissions, GitLab-side state.
- `mise run test:isolation`: builds the image and checks the runner container's isolation. CI runs it on every PR that touches app code.

## Tests

- Prefer unit and Postgres tests. Simulate GitLab with the recorded fixtures and fakes in `apps/server/src/test-support/`; extend them when a new payload appears.
- A GitLab test only for behaviour a fake cannot show: what GitLab accepts, returns or does on its side. One scenario per behaviour; the logic around it goes in unit tests.
- Test behaviour at boundaries, not implementation details, copy text or trivial code. Delete a test that duplicates another or cannot fail for a real bug.
- `docs/testing.md`: suites, harnesses, and what only a slow suite covers.

## Stack

Follows https://github.com/BlackDark/agent-presets/blob/main/stack/core.md. Deviations: PostgreSQL only (replicas share state); web app on Solid 2 (ADR 0007) with Kobalte and the TanStack Router/Query release candidates for Solid 2. Own `Icon` component in `apps/web` renders `lucide` nodes (`lucide-solid` targets Solid 1). No size budget.

## Map

- `GLOSSARY.md`: domain terms; use them.
- `docs/adr/`: hard-to-reverse decisions. `docs/backlog.md`: deferred topics.
- `docs/gitlab-behaviour.md`: what GitLab CE does beyond its docs, per tier. Read before changing the adapter.
- `docs/prior-art.md`: behavioural spec from the PR-Agent fork, not code to port.
- `docs/install.md`, `docs/features.md`, `docs/faq.md`: user docs; `CONTRIBUTING.md`: dev setup.
- `apps/web`: Solid 2 + Vite; strings in `apps/web/messages/en.json` (Paraglide; `src/paraglide` is generated on `postinstall`).
- `assets/`: logo; its README says how to change it. `docs/agents/`: issue tracker, triage labels, domain-doc layout.

## Every change

Same PR, only what it touches: tests for the changed behaviour; the `docs/` pages that describe it; `docs/features.md` for user-visible features; the README only when one of its lines stops being true (shape: https://github.com/BlackDark/agent-presets/blob/main/stack/docs.md).

Agent-read docs (this file, `docs/testing.md`, `docs/agents/`) stay short: rules and non-obvious facts, no lists the code already shows.

## Git

- Conventional Commits, one topic per PR. Merge by rebase when commits are logically separate, else squash.
- PR already merged → new branch from `origin/main`, new PR. Force-push only with `--force-with-lease`, on own branches.
- release-please opens the release PR; merging it tags `vX.Y.Z` and publishes the image to GHCR. `feat` and `fix` reach the changelog.
- CodeQL is its own workflow, not part of `check`.
- CI time costs: after touching `.github/workflows/`, deps or the build, check job timings. A new slow step gets a cache (main saves, PRs restore, keyed on the lockfile), a path filter or a parallel job (https://github.com/BlackDark/agent-presets/blob/main/snippets/ci.yml).

## Boundaries

- `sudo`, system packages, global installs: ask the user, saying what and why.
- Running user processes stay up; test on other ports.
- Code, comments, docs and commits in English.

## Gotchas

- Worktrees share the compose project name and GitLab port 58080: a second `test:gitlab` needs its own `COMPOSE_PROJECT_NAME` and port.
- Test Postgres runs on tmpfs; a leaked database fills it ("No space left on device"). Tests drop theirs and `globalSetup` sweeps old ones; restart the container if it still fills.
- Never pass the shared `sql` client to `drizzle()` in a long-running role: drizzle rewrites its JSON serializers and `sql.json` breaks. Give drizzle its own client.
- An advisory lock lives as long as its connection: its holder needs its own client with `idle_timeout: 0` and `max_lifetime: null`.
- The engine's file tools need `rg` and `fd` on the PATH (mise pins them; the image installs them).
- The image's web stage uses Debian `oven/bun`: `@solidjs/compiler` has no musl binary.
- Paraglide's message-format plugin is a local dev dependency referenced by path in `apps/web/project.inlang/settings.json`, so compiling needs no CDN.
- `mise run web:demo` reseeds only its own `crunch_web_demo` database.
- Run Vitest as `bun --bun vitest`: its bin is `#!/usr/bin/env node`.
- Clean up with Vitest's `onTestFinished` (runs in reverse, after `afterEach`), not hand-rolled arrays.
- Use core's `trimSlashes` and `findForge`: CodeQL flags `/\/+$/` as a polynomial regex.
- GitHub Actions runs `bash -e`, which ignores failures inside `&&` lists: one check per line in `run` steps.
- Solid 2 dev mode refuses effects created in `onSettled`; create them in the component body. `<For keyed={fn}>` passes accessors (`row()`); key server lists by a stable field, or each refetch rebuilds the DOM.
