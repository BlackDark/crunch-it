# Testing

Durable tests cover boundaries only. The test names say what each file checks; this page says how the suites run and what only a slow suite can show.

## Suites

| Suite | Runs | Where |
| --- | --- | --- |
| `mise run check` | every commit, every CI run | unit, Postgres integration, Forge adapter against recorded or stubbed responses |
| `mise run test:gitlab` | release-please PR (required), manual CI runs | `*.gitlab.test.ts` against GitLab CE |
| `mise run test:isolation` | CI on every PR that touches app code (about 90 s, in parallel) | `*.isolation.test.ts` against the built image |
| `mise run eval <casesDir>` | manual, outside `check` | offline case directories (`snapshot.json`, `expected.yaml`, optional `repo/` and `context/`; `expected.yaml` lists new Findings and, under `resolutions`, the judgement of open ones, as in `apps/server/src/eval/cases/resolutions`) against `models` from `CRUNCH_IT_CONFIG`; supports `--baseline`, `--out`, `--verify`/`--no-verify` |

Neither slow suite runs locally by default. Start the GitLab suite in CI (`workflow_dispatch` on the PR branch) only when the change alters what is sent to or read from GitLab; otherwise the release PR runs it.

## What goes where

- **Unit or Postgres test** (default): any logic, including Forge handling that recorded payloads or fakes can drive. Add a recorded payload or extend a fake rather than reaching for GitLab.
- **GitLab test**: only what GitLab itself decides: which requests it accepts, the shape it returns, permissions per role, and its own state (discussion positions and resolution, reviewer state, approvals, draft notes, webhook delivery). One scenario per behaviour.
- **Isolation test**: what the container boundary enforces (read-only mounts, users, network, environment).
- **Manual**: Premium-only behaviour (request-changes blocking, approval rules, several reviewers) cannot run on CE. `apps/server/src/forge/capabilities.test.ts` covers the adapter's side; the manual steps are in `docs/gitlab-behaviour.md`.

## Harnesses

- **Postgres**: each test gets its own database, cloned from a template that `test-support/template-database.ts` migrates once per migration set. Migration tests and the role start-up tests in `roles.test.ts` start empty. `db:check` fails when `schema.ts` changes without a migration.
- **Webhooks**: recorded GitLab payloads in `test-support/gitlab/fixtures/`, signed and sent through the real route. GitLab sends no Note Hook for system notes, so that case edits a recorded note.
- **Scheduler**: `scheduling/*.test.ts` drive the scheduler hook as ingress does and watch worker loops claim. Windows are a few hundred milliseconds; retry tests read `not_before` and then move it to now instead of waiting. A killed pod is a Run left `running` or `publishing` with an expired lease.
- **Runner supervisor**: `runner/supervisor.test.ts` runs it in the test process with a real engine child, for what ends a Run (cancel, closed connection, watchdog).
- **Model**: a scripted OpenAI-compatible stub (`engine/scenario-model.ts`) replays a scenario's replies and tool calls, so Runs are deterministic and free. Engine tests start pi once per test, so keep their number small.
- **Repo cache**: real `git` against bare repositories served as `file://` or through `git http-backend`, including a hostile fixture (hooks, filters, LFS, `ext::` submodules, escaping symlinks).
- **Pi Profile**: `test-support/npm-registry.ts` serves fixture packages and can republish a version with other content. The real `pi-web-access` package is never fetched.
- **Web API**: a fake GitLab (OAuth and member lookups on a local Hono server). The OAuth flow against a real GitLab is not tested; the fake follows GitLab's documented endpoints.
- **Web app**: type-checked by `check`, built by CI; pure logic in `apps/web/src/lib` has unit tests; no browser tests. Tests of Solid's reactivity are named `*.solid.test.ts` and run in Vitest's `solid` project, which loads solid-js's browser build: under Node's default conditions solid-js loads its server build, where signals never update. `mise run web:demo` serves seeded data for manual checks and screenshots.
- **Sanitiser**: the cases live in `packages/core/src/sanitise.test.ts`; one GitLab test checks that none of them approves on a real instance.

## GitLab suite

- Starts the `gitlab` service from `compose.yaml` (GitLab CE, a 5 GB image, about 3 GB memory, one to two minutes to boot) and removes it afterwards. The global setup creates a root token through `gitlab-rails runner` and allows webhooks to the host, which GitLab blocks by default.
- Helpers in `test-support/gitlab/`: groups, projects, access tokens (Bot Users) and rotation, scripted merge requests, test hook deliveries, a webhook receiver reachable as `host.docker.internal`. Each test makes its own group. Humans are users with impersonation tokens.
- A hook subscribes to merge request events only in tests that push: GitLab can deliver a merge request's `open` event after the hook exists.
- A second local run needs its own `COMPOSE_PROJECT_NAME`, `CRUNCH_IT_GITLAB_PORT` and `CRUNCH_IT_DB_PORT`, or the runs delete each other's container.
- CI splits the files across six jobs (`vitest.sequencer.ts`), each with its own GitLab, started from a cached seed that the `gitlab-seed` job builds on main once per GitLab config and month (`.github/scripts/gitlab-seed.sh`). Files run one after another within a job (GitLab uses most of the 4 vCPUs), so split a file that runs much longer than the others.
- The release PR's CI starts once a maintainer approves its workflow runs, because a bot opened the PR.

## Isolation suite

`compose.isolation.yaml` stands in for a worker pod: a `runner` container (read-only root, no capabilities, own user, shared group as `fsGroup`), a `worker` container holding the repo cache, token file, Forge token and `DATABASE_URL`, and Postgres. Unix sockets do not cross Docker Desktop's VM boundary, so the test reaches the socket through `docker compose exec worker`. On macOS bind mounts ignore ownership, so `fsGroup` is only exercised on Linux (CI).

## Running as root

Root ignores permission bits. Under root (a dev container, for example) the profile tests check the mode bits instead of a refused write; CI and the image run as a normal user and check both.
