# Features

Terms in capitals (Run, Finding, Verdict) are defined in [GLOSSARY.md](../GLOSSARY.md).

## Reviews

- Inline discussions with a title, severity and category badges, committable suggestions with the right line range, and a walkthrough.
- One status comment per merge request, edited in place, with the Verdict, a table of open findings, a reviewer guide (effort, risk, files to read first, tests), the running state, and a Run history with token use and cost, and each model call of the Run with its Purpose (review, walkthrough or reply), marking calls on the fallback model. Optionally a `review-effort::<1-5>` label on the merge request.
- Incremental reviews of only what changed since the last review, a check of every open Finding in the changed files (fixed ones get a `Fixed in <commit>` line and their thread is resolved, also when a person had already resolved it after the fix or the file was taken back), automatic Cohort splitting for large diffs, confined structural code search (`ast_search`), and a full review when history changes or the target branch moves.
- A verdict policy: request changes at a configurable severity, optional approval, and comment-only Runs for forks and unprotected targets.

### Inline discussion

![crunch-it inline diff discussion with severity badge and committable suggestion](https://github.com/user-attachments/assets/67777ce6-3bc5-4f89-977b-2413eba3981f)

### Status comment

![crunch-it status comment with verdict, open findings table, reviewer guide and run history](https://github.com/user-attachments/assets/c906d431-4f2a-42aa-8c78-139ff9195a06)

## Conversation

- Replies in a review thread get an answer from the agent. Several threads are answered together, each on its own context.
- `@bot review` and `@bot full review` start a Run, with allowed `key=value` overrides. `pause` and `resume` stop and restart automatic Runs; each answers in the thread, and a paused merge request shows a box at the top of the Status Comment.

## Configuration

- Layers: built-in defaults, host config, a settings project in each ancestor group (stacked top-down, so a parent group's guidance reaches every subgroup), `.crunch-it.yml` in the repository, then per-command overrides. A generated JSON Schema gives editors completion.
- Path-specific instructions (scoped to files in the diff), built-in deterministic domain checklists (`review.checklists.disable`), ignore globs, ignored authors and labels, optional second-pass Finding verification (`review.verify`), language and prompt replacements.
- Model roles for review and summary with a fallback on the last attempt, and a host price table.

## Operations

- Webhook driven with signed per-project secrets and rotation, or one signed group webhook for a whole group (GitLab Premium).
- Runs survive crashes: publishing resumes from a stored plan, expired leases are reaped, and failed Runs retry with backoff.
- A Prometheus `/metrics` endpoint on its own port with queue depth, Run outcomes and durations, unacknowledged attention Runs, Findings, model calls (by model, Purpose and fallback), tokens and cost, read from Postgres so every replica agrees.
- `crunch-it usage` reports cost, tokens, Runs and Findings per Project, group subtree or day, and cost and tokens per model or Purpose, as a table, CSV or JSON.
- Learnings (experimental, off by default): `@<bot> learn <rule>` teaches the Bot User a Project convention, a Maintainer confirms it, and later Reviews and replies follow it. The agent can propose rules from Findings people dismissed. The web app and `crunch-it learnings` add group-wide rules and manage them. See [config.md](config.md), Learnings.
- A web app on the `api` role (sign in with GitLab; dark/light theme, mobile to wide screens; shows the running version with a link to its release; see [config.md](config.md), Web app; try it with `mise run web:demo`):
  - **Overview & usage**: spend per day and Project, live budget caps against today's and this month's spend (a filterable page lists them all), cost per model and Purpose (review, walkthrough, reply), exportable usage grouped by Project/group/day/model/Purpose, and dismissed-Finding share per category (experimental).
  - **Change Requests & Runs**: Change Requests by latest Run or cost, with drill-down per Project, Change Request and Run (optional `showAuthors` column and filter for Maintainers), plus a Runs page showing active Runs, queue order and wait reasons, finished Runs, and Runs needing attention on Overview, which a Maintainer acknowledges once handled. Silent skips (ignored bots, drafts, paused) stay out of Overview, Usage, the Project page, the Change Requests list and Finished Runs; a toggle shows them on the last two, and a Change Request's own page still lists them.
  - **Settings & Learnings**: each Project's effective settings and layer sources (for Maintainers), and full management of Project and group Learnings (create, edit, accept, disable, move to a group, or restore).
- A Pi Profile of pinned npm or git packages, built once by the `builder` role and unpacked read-only on workers.

## Web app

### Runs

Live queue counts, active worker runs, and waiting order with retry and wait reasons.

![crunch-it runs queue showing active and waiting review runs](https://github.com/user-attachments/assets/60023844-ce3a-449d-9f13-6522e97e8711)

### Usage

Spend, tokens, Runs and Findings across Projects, groups, days, models or Purposes, with CSV export.

![crunch-it usage breakdown by project with tokens, findings and cost](https://github.com/user-attachments/assets/8b821209-ad23-41cc-9229-763c444a9d66)

### Learnings

Review, accept, edit or disable Project and group conventions proposed from Findings or `@<bot> learn`.

![crunch-it learnings view showing pending review rules and confirmation details](https://github.com/user-attachments/assets/1e212134-ee7f-4831-96dc-b0ff037a9c1b)


