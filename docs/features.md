# Features

Terms in capitals (Run, Finding, Verdict) are defined in [GLOSSARY.md](../GLOSSARY.md).

## Reviews

- Inline discussions with a title, severity and category badges, committable suggestions with the right line range, and a walkthrough.
- One status comment per merge request, edited in place, with the Verdict, a table of open findings, a reviewer guide (effort, risk, files to read first, tests), the running state, and a Run history with token use and cost, and each model call of the Run with its Purpose (review, walkthrough or reply), marking calls on the fallback model. Optionally a `review-effort::<1-5>` label on the merge request.
- Incremental reviews of only what changed since the last review, and a full review when history changes or the target branch moves.
- A verdict policy: request changes at a configurable severity, optional approval, and comment-only Runs for forks and unprotected targets.

## Conversation

- Replies in a review thread get an answer from the agent.
- `@bot review` and `@bot full review` start a Run, with allowed `key=value` overrides. `pause` and `resume` stop and restart automatic Runs; each answers in the thread, and a paused merge request shows a box at the top of the Status Comment.

## Configuration

- Layers: built-in defaults, host config, a settings project in each ancestor group (stacked top-down, so a parent group's guidance reaches every subgroup), `.crunch-it.yml` in the repository, then per-command overrides. A generated JSON Schema gives editors completion.
- Path-specific instructions, ignore globs, ignored authors and labels, language and prompt replacements.
- Model roles for review and summary with a fallback on the last attempt, and a host price table.

## Operations

- Webhook driven with signed per-project secrets and rotation.
- Runs survive crashes: publishing resumes from a stored plan, expired leases are reaped, and failed Runs retry with backoff.
- A Prometheus `/metrics` endpoint on its own port with queue depth, Run outcomes and durations, Findings, tokens and cost, read from Postgres so every replica agrees.
- `crunch-it usage` reports cost, tokens, Runs and Findings per Project, group subtree or day, and cost and tokens per model or Purpose, as a table, CSV or JSON.
- Learnings (experimental, off by default): `@<bot> learn <rule>` teaches the Bot User a Project convention, a Maintainer confirms it, and later Reviews and replies follow it. The agent can propose rules from Findings people dismissed. The web app and `crunch-it learnings` add group-wide rules and manage them. See [config.md](config.md), Learnings.
- A web app on the `api` role: sign in with your GitLab account to see spend per day and Project, every budget cap against today's and this month's spend, cost per model and per Purpose (review, walkthrough, reply), the Change Requests that cost the most with pages per Project, Change Request and Run down to the Run that caused a cost, optionally, with `showAuthors`, the author of each Change Request as a column, a filter and on its page for Maintainers, a Runs page with what is running, the queue in the order workers pick it and why each Run waits, and finished Runs, Runs that need attention on Overview, each Project's effective settings and the layer every value comes from (for Maintainers), usage you can group, filter by Project and export, the share of Findings people dismissed per category (experimental), and the Learnings of the Projects you can see, which a Maintainer can create, edit, accept, disable, move to a group or restore there. Follows the device's light or dark theme unless you pick one, built for phones up to wide screens. See [config.md](config.md), Web app; try it with `mise run web:demo`.
- A Pi Profile of pinned npm or git packages, built once by the `builder` role and unpacked read-only on workers.

