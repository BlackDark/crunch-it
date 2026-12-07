# crunch-it

Self-hosted AI code reviewer for merge requests (GitLab first), driven by webhooks, with pi as the review engine.

## Verify

`mise run check`: Biome, `tsc --noEmit` and Vitest, including Postgres integration tests. It starts the Postgres container from `compose.yaml`, so Docker must be running. `mise run db:down` stops it.

`mise run test:gitlab`: onboarding and adapter tests against a real GitLab CE container from `compose.yaml` (needs Docker with about 3 GB free memory). Not part of `check`; CI runs it only before a release and on manual runs, so run it yourself before committing GitLab-facing changes. `mise run test:isolation`: builds the image and checks the runner container's isolation with Docker Compose (`compose.isolation.yaml`). Not part of `check`.

## Stack

Follows https://github.com/BlackDark/agent-presets/blob/main/stack/core.md.
Deviations: Node runtime instead of Bun (pi needs Node >=22.19); PostgreSQL only (several replicas share state).

## Map

- `GLOSSARY.md`: domain language. Use its terms.
- `docs/adr/`: decisions that are hard to reverse.
- `docs/backlog.md`: deferred topics with their reason.
- `docs/prior-art.md`: what the PR-Agent fork already solved for GitLab; behavioural spec, not code to port.
- `docs/agents/`: issue tracker, triage labels, domain-doc layout for skills.

## Git

- Conventional Commits. One topic per PR.
- Merge: rebase when the commits are logically separate, squash otherwise.

## Boundaries

- `sudo`, system packages, global installs: the user runs them; ask with what and why.
- Language: code, comments, docs, commits in English.
