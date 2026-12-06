# review-ai-proto

Self-hosted AI code reviewer for merge requests (GitLab first), driven by webhooks, with pi as the review engine.

## Verify

No code yet. The first implementation slice adds `mise run check` and this section then names it.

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
