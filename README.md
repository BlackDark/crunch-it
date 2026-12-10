<div align="center">

<img src="assets/logo.svg" alt="" width="96" height="96">

# crunch-it

**Self-hosted AI code reviewer for GitLab merge requests.**<br>
It reviews every push on your own infrastructure with the pi coding agent and answers like a native reviewer: inline discussions, committable suggestions and one status comment. An open source alternative to hosted reviewers such as CodeRabbit.

[![CI](https://github.com/BlackDark/crunch-it/actions/workflows/ci.yml/badge.svg)](https://github.com/BlackDark/crunch-it/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/BlackDark/crunch-it)](https://github.com/BlackDark/crunch-it/releases/latest)
[![License](https://img.shields.io/github/license/BlackDark/crunch-it)](LICENSE)

</div>

## Why

Hosted AI reviewers need your source code and a token for your Forge on someone else's servers. crunch-it runs in your cluster, talks to the model endpoint you choose, and keeps the agent away from every Forge credential.

- Credentials stay with the worker. The agent runs in a separate runner container with no database access, no Forge token and a read-only view of the checked-out change ([ADR 0002](docs/adr/0002-agent-holds-no-forge-credentials.md)).
- Pushes are reviewed incrementally. A Finding keeps its thread across pushes, resolves when the code is fixed and stays dismissed when a human resolves it.
- Costs have a ceiling. Per-Run, per-hour, per-day and per-month caps apply to tokens and money, using prices you set, and a host can give a Project or a whole group its own daily and monthly caps.
- One dependency besides the Forge: PostgreSQL. Several replicas share state through it.

## Install

Each release publishes a multi-arch image to `ghcr.io/blackdark/crunch-it`, which runs one of the roles `api`, `worker`, `runner`, `builder` or `all`. Each image carries a signed build provenance attestation; check it before you deploy:

```bash
gh attestation verify oci://ghcr.io/blackdark/crunch-it:<version> --repo BlackDark/crunch-it \
  --signer-workflow BlackDark/crunch-it/.github/workflows/release.yml
```

To run it from source instead:

```bash
git clone https://github.com/BlackDark/crunch-it && cd crunch-it
mise install && bun install
mise run db:up
CRUNCH_IT_MODE=development DATABASE_URL=postgres://crunch:crunch@127.0.0.1:55432/crunch \
  bun apps/server/src/main.ts all
```

That starts every role in one process on port 8080. Runs need a model, so set `models` or `scenarioFile` in the host config. Host settings, onboarding a GitLab group and the role layout are in [docs/config.md](docs/config.md) and [docs/deployment-options.md](docs/deployment-options.md).

## Features

### Reviews

- Inline discussions with a title, severity and category badges, committable suggestions with the right line range, and a walkthrough.
- One status comment per merge request, edited in place, with the Verdict, a table of open findings, a reviewer guide (effort, risk, files to read first, tests), the running state, and a Run history with token use and cost. Optionally a `review-effort::<1-5>` label on the merge request.
- Incremental reviews of only what changed since the last review, and a full review when history changes or the target branch moves.
- A verdict policy: request changes at a configurable severity, optional approval, and comment-only Runs for forks and unprotected targets.

### Conversation

- Replies in a review thread get an answer from the agent.
- `@bot review` and `@bot full review` start a Run, with allowed `key=value` overrides. `pause` and `resume` stop and restart automatic Runs.

### Configuration

- Layers: built-in defaults, host config, a settings project in each ancestor group (stacked top-down, so a parent group's guidance reaches every subgroup), `.crunch-it.yml` in the repository, then per-command overrides. A generated JSON Schema gives editors completion.
- Path-specific instructions, ignore globs, ignored authors and labels, language and prompt replacements.
- Model roles for review and summary with a fallback on the last attempt, and a host price table.

### Operations

- Webhook driven with signed per-project secrets and rotation.
- Runs survive crashes: publishing resumes from a stored plan, expired leases are reaped, and failed Runs retry with backoff.
- A Prometheus `/metrics` endpoint on its own port with queue depth, Run outcomes and durations, Findings, tokens and cost, read from Postgres so every replica agrees.
- `crunch-it usage` reports cost, tokens, Runs and Findings per Project, group subtree or day, as a table, CSV or JSON.
- Learnings (experimental, off by default): `@<bot> learn <rule>` teaches the Bot User a Project convention, a Maintainer confirms it, and later Reviews and replies follow it. The agent can propose rules from Findings people dismissed. The web app and `crunch-it learnings` add group-wide rules and manage them. See `docs/config.md`, Learnings.
- A web app on the `api` role: sign in with your GitLab account to see spend per day and Project, every budget cap against today's and this month's spend, usage you can group, filter by Project and export, the share of Findings people dismissed per category (experimental), and the Learnings of the Projects you can see, which a Maintainer can create, edit, accept, disable, move to a group or restore there. Dark by default, built for phones up to wide screens. See `docs/config.md`, Web app; try it with `mise run web:demo`.
- A Pi Profile of pinned npm or git packages, built once by the `builder` role and unpacked read-only on workers.

## FAQ

### Does it work with GitHub or Gitea?

No. GitLab is the only Forge today. The adapter interface is built for more; see [the backlog](docs/backlog.md).

### Does it need GitLab Premium?

No. It is tested against GitLab CE. Several reviewers on one merge request and merge blocking by requested changes depend on the tier; [docs/gitlab-behaviour.md](docs/gitlab-behaviour.md) lists what was verified where.

### Which models can it use?

Any OpenAI-compatible endpoint, or a provider that pi knows by name, such as DeepSeek. The key's environment variable is named in the host config and mounted only into the runner.

### Can I try it without paying for a model?

In development mode a scenario file replays scripted model answers, and every Review is marked as simulated. The test suite uses the same mechanism.

### Can the agent see my GitLab token?

No. The worker holds all Forge credentials and publishes the result. The agent receives files, a diff and tools for reading them, nothing else.

## Development

Requires [mise](https://mise.jdx.dev) and Docker.

```bash
git clone https://github.com/BlackDark/crunch-it && cd crunch-it
mise install && bun install
mise run check
```

`mise run web:demo` serves the web app on seeded data with a fake GitLab sign-in at http://localhost:8090; `mise run web:dev` adds hot reload.

`mise run test:gitlab` runs the adapter and end-to-end tests against a GitLab CE container and needs about 3 GB of memory. CI runs it only on the release PR, so run it before committing GitLab-facing changes. More in [docs/testing.md](docs/testing.md).

Issues and PRs are welcome; run `mise run check` first.

---

<p align="center">
<a href="https://github.com/BlackDark/crunch-it/issues/new">Report a bug</a> · License: <a href="LICENSE">MIT</a><br>
<sub>crunch-it is not affiliated with GitLab or CodeRabbit.</sub>
</p>
