<div align="center">

<img src="assets/logo.svg" alt="" width="96" height="96">

# crunch-it

**Self-hosted AI code reviewer for GitLab merge requests.**<br>
It reviews every push on your own infrastructure with the pi coding agent and answers like a human reviewer: inline discussions, committable suggestions and one status comment. An open source alternative to hosted reviewers such as CodeRabbit.

[![CI](https://github.com/BlackDark/crunch-it/actions/workflows/ci.yml/badge.svg)](https://github.com/BlackDark/crunch-it/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/BlackDark/crunch-it)](https://github.com/BlackDark/crunch-it/releases/latest)
[![License](https://img.shields.io/github/license/BlackDark/crunch-it)](LICENSE)

[Install](docs/install.md) · [Configuration](docs/config.md) · [Features](docs/features.md) · [FAQ](docs/faq.md) · [Changelog](CHANGELOG.md)

<img src="https://github.com/user-attachments/assets/567de4cd-a514-4911-90cf-14283f5faf06" alt="crunch-it overview dashboard showing spend, runs, queue and daily cost" width="900">

</div>

## Why

Hosted AI reviewers need your source code and a GitLab token on someone else's servers. crunch-it runs in your cluster, talks to the model endpoint you choose, and keeps the AI agent away from every GitLab credential.

- **Your credentials stay put**: the agent runs in an isolated container with no database, no token and a read-only checkout.
- **Reviews follow the merge request**: each push is reviewed incrementally; fixed issues resolve, dismissed ones stay dismissed.
- **Costs have a ceiling**: per-run, hourly, daily and monthly caps on tokens and money; projects and groups can get their own.
- **Simple to run**: PostgreSQL is the only dependency; replicas share state through it.

## Install

Each release publishes a multi-arch image to `ghcr.io/blackdark/crunch-it`. Roles, signature check and host config: [docs/install.md](docs/install.md). To try it from source:

```bash
git clone https://github.com/BlackDark/crunch-it && cd crunch-it
mise install && bun install && mise run db:up
CRUNCH_IT_MODE=development DATABASE_URL=postgres://crunch:crunch@127.0.0.1:55432/crunch \
  bun apps/server/src/main.ts all
```

That starts everything on port 8080. Set `models` (or `scenarioFile` for scripted answers) in the host config first.

## Features

### Reviews

- **Inline discussions** with severity, category and committable suggestions.
- **One status comment** per merge request: verdict, open issues, reviewer guide, cost.
- **Incremental reviews** of new pushes; a full review when history changes.

<table>
  <tr>
    <td><img src="https://github.com/user-attachments/assets/67777ce6-3bc5-4f89-977b-2413eba3981f" alt="crunch-it inline diff discussion with severity badge and committable suggestion"></td>
    <td><img src="https://github.com/user-attachments/assets/c906d431-4f2a-42aa-8c78-139ff9195a06" alt="crunch-it status comment with verdict, open findings table, reviewer guide and run history"></td>
  </tr>
</table>

### Conversation

- **Replies** in a review thread get an answer.
- **Commands**: `@bot review`, `@bot full review`, `pause`, `resume`.

### Configuration

- **Layered settings**: defaults, host, parent groups, `.crunch-it.yml`, per-command overrides.
- **Per-path instructions**, ignore rules, language and prompt overrides.
- **Model roles** with fallback and your own price table.

### Operations

- **Crash-safe runs** with retries; Prometheus metrics and a usage report.
- **Web app** (dark/light, mobile-friendly): overview, live run queue, spend & budget caps, usage and learned rules.

All features: [docs/features.md](docs/features.md).

## More

- [FAQ](docs/faq.md): GitHub support, GitLab tiers, models, trying it for free
- [Contributing](CONTRIBUTING.md): dev setup, test suites, `mise run check`. Issues and PRs are welcome.

---

<p align="center">
<a href="https://github.com/BlackDark/crunch-it/issues/new">Report a bug</a> · License: <a href="LICENSE">MIT</a><br>
<sub>crunch-it is not affiliated with GitLab or CodeRabbit.</sub>
</p>
