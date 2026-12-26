# Configuration

Schema lives in `packages/core` as Zod (`configLayerSchema`), with a generated JSON Schema for editor completion in `packages/core/crunch-it.schema.json`. After changing the schema, regenerate it with `bun run --filter @crunch-it/core schema`; a test fails while the file is stale. Format: YAML. File name `.crunch-it.yml`.

## Layers, lowest to highest

1. Built-in defaults.
2. Host config (file and environment, see Host config below). Secrets come from environment or Kubernetes Secrets.
3. Group settings Projects: a Project named `crunch-it-settings` in a Forge group, with `.crunch-it.yml` read from its default branch through the repository files API. The walk starts at the outermost allow-list `groups` entry that contains the Project (its group is the Project's namespace, or it has `includeSubgroups: true` and is a prefix at a `/` boundary) and goes down to the Project's own group. Every group on the way that has a settings Project with a `.crunch-it.yml` adds a layer, top group first, so `platform` guidance reaches `platform/backend/api` even when `platform/backend` has its own settings. A group without a settings Project, with an empty one (no default branch) or without `.crunch-it.yml` is skipped. Each level is read with the `discoveryCredential`, or the `credential` when none is set, of the nearest `groups` entry that contains that level, so nested entries with their own credentials keep working (see Onboarding). A project reached only through a `projects` entry has no group layer. Each level costs up to two Forge reads at Run start (ADR 0005).
4. Project file, read from the config ref (ADR 0003): the target branch when it is protected or the default branch, otherwise the default branch. Never the merge request head.
5. Per-command overrides: only `@<bot> review` and `@<bot> full review` accept them, as `key=value` pairs after the command, limited to the keys the host lists in `commandOverrides` (for example `@<bot> review review.minSeverity=high`). Each value is read as a YAML scalar and checked against the config schema.

Keys with security or cost impact are host-only: model endpoints and keys, price table, auto-approve ceiling, Context Ref permissions, budgets, the `web.enabled` ceiling and web tool list, scenario mode, prompt files. Lower layers may only tighten these, never loosen them. `context.ref` is host-permitted and applies only to `AGENTS.md` and skills.

The worker resolves the layers when a Run starts, before it writes the Status Comment, and stores the sha256 of the effective config on the Run (`run.config_hash`). Layer keys merge as follows: `language`, `review.minSeverity`, `review.requestChangesAt`, `review.maxFindings`, `review.suggestionMaxLines`, `review.verify`, `context.ref`, `web.enabled`, `approval.enabled`, `labels.effort` and each `statusComment.reviewerGuide` row take the highest layer's value; `learnings.enabled` is the AND of every layer that sets it, so a group or Project that turns Learnings off cannot be turned back on below it; `instructions` and `review.pathInstructions` append in layer order, lowest first; `review.ignoreGlobs`, `autoReview.ignoreAuthors` and `autoReview.ignoreLabels` add to the lists below them, so a project or subgroup cannot remove the defaults or a parent group's entries. The group levels merge with these same rules, so a scalar key takes the nearest group's value. The hash covers the merged result.

A group settings file or project file that sets a host-only key (any host config key that is not a layer key) loses that key, and the Status Comment says so; the rest of the file applies. A file that is not valid YAML, is not a mapping, has an unknown key or an invalid value is ignored whole, with a notice in the Status Comment naming the key and what it accepts, and every other layer, above or below it, still applies. A 404 means the file is absent; any other failed read, at any group level, fails the Run for retry.

## Host config

`hostConfigSchema` in `packages/core` validates it, and `apps/server/src/host-config.ts` loads it. The YAML file named by `CRUNCH_IT_CONFIG` is read first, then environment variables override its keys. An invalid value stops the process at start with a message naming the key.

| Key | Environment | Values |
| --- | --- | --- |
| `mode` | `CRUNCH_IT_MODE` | `production` (default) or `development` |
| `databaseUrl` | `DATABASE_URL` | `postgres://` or `postgresql://` URL |
| `port` | `CRUNCH_IT_PORT` | Listen port; defaults per role (`docs/deployment-options.md`) |
| `metricsPort` | `CRUNCH_IT_METRICS_PORT` | Port of `GET /metrics` on the `api` and `all` roles; unset (the default) serves no metrics. Must differ from the role's listen port (`port`, or 8080), so metrics are never served next to webhook ingress. See Metrics |
| `metricsProjectLabels` | (file only) | Whether metrics carry a `project` label, default `true`. Turn it off on large instances; series then stop at the top-level group |
| `publicUrl` | `CRUNCH_IT_PUBLIC_URL` | Base URL the Forge sends webhooks to, and the address of the web app |
| `authSecret` | `CRUNCH_IT_AUTH_SECRET` | Secret that signs web sessions, at least 32 characters. Required on `api` and `all` once a `forges` entry has `oauth`. See Web app |
| `webDir` | `CRUNCH_IT_WEB_DIR` | Absolute path of the built web app; `api` and `all` serve it. The image sets it to `/app/apps/web/dist` |
| `webhookSecret` | `CRUNCH_IT_WEBHOOK_SECRET` | Master secret for webhook signing tokens, at least 32 characters |
| `webhookSecretVersion` | `CRUNCH_IT_WEBHOOK_SECRET_VERSION` | Key version of `webhookSecret`, default 1 |
| `webhookPreviousSecret` | `CRUNCH_IT_WEBHOOK_PREVIOUS_SECRET` | The master secret before the last rotation, valid as version `webhookSecretVersion - 1` |
| `forges` | (file only) | The allow-list, see Onboarding |
| `repoCacheDir` | `CRUNCH_IT_REPO_CACHE_DIR` | Absolute path of the repo cache, default `<tmpdir>/crunch-it/repos` |
| `repoCacheMaxAgeDays` | `CRUNCH_IT_REPO_CACHE_MAX_AGE_DAYS` | Remove a clone unused for this many days, default 7 |
| `repoCacheMaxSizeGb` | `CRUNCH_IT_REPO_CACHE_MAX_SIZE_GB` | Remove the least recently used clones while the cache is larger, default 20 |
| `repoCacheSweepMinutes` | `CRUNCH_IT_REPO_CACHE_SWEEP_MINUTES` | Interval of the cache and Run directory sweep, default 60 |
| `runDir` | `CRUNCH_IT_RUN_DIR` | Absolute path under which each Run gets its directory, default `<tmpdir>/crunch-it/runs` |
| `models` | (file only) | `review`, `summary` and optional `fallback`, see Models; `apiKeyEnv` names the variable holding the key |
| `prices` | (file only) | Price table keyed by model name: `{ input, output, cacheRead, cacheWrite }` in USD per million tokens. A model missing from it is unpriced |
| `scenarioFile` | `CRUNCH_IT_SCENARIO_FILE` | Absolute path of a scenario file; `development` mode only. The worker replays it as the model and every Review is marked simulated |
| `language`, `instructions`, `review`, `autoReview`, `context`, `web`, `approval`, `statusComment`, `labels`, `learnings` | (file only) | The host's review layer, the same keys as `.crunch-it.yml` |
| `allowedContextRefs` | (file only) | Which `context.ref` values lower layers may use besides `target`: `head`, `branch` (a named branch). Default none |
| `prompts` | (file only) | `review`, `walkthrough` and `reply`, each the absolute path of a template that replaces the built-in prompt. The worker reads it at Run start; a missing file fails the Run |
| `runnerSocket` | `CRUNCH_IT_RUNNER_SOCKET` | Absolute path of the runner's control socket on the IPC volume. Required for `runner`; when set, `worker` and `all` run Runs through it instead of a child process |
| `runnerWatchdogSeconds` | `CRUNCH_IT_RUNNER_WATCHDOG_SECONDS` | The runner kills a Run's engine after this long, default 1800 |
| `profile` | (file only) | The Pi Profile spec the builder seeds on first start (`docs/pi-profile.md`): `packages`, `agentsMd`, `agentFiles`, `integrity`. Default: `npm:pi-web-access@0.48.0` with its integrity hash and `web-search.json` turning `githubClone` off. Later changes go through `crunch-it profile` |
| `profileDir` | (file only) | Absolute path where workers unpack profiles, default `<tmpdir>/crunch-it/profiles`; must not overlap `runDir` or `repoCacheDir` |
| `profileKeep` | (file only) | Ready specs besides the active one whose tarballs are kept for rollback, default 10 |
| `profileMaxTarballMb` | (file only) | Largest profile tarball the builder stores and a worker downloads, default 200 |
| `profileMaxUnpackedMb` | (file only) | Largest unpacked profile, default 1000 |
| `webAllowed` | (file only) | Whether Runs may get web tools at all, default `false`. The ceiling on `web.enabled` |
| `webTools` | (file only) | The web tools a Run gets when `web.enabled` and `webAllowed` both hold, default `[web_search]` |
| `commandOverrides` | (file only) | Layer keys that `review` and `full review` may override, as dotted paths: `language`, `instructions`, `review.minSeverity`, `review.maxFindings`, `review.suggestionMaxLines`, `review.verify`, `context.ref`, `web.enabled`. Default `[review.minSeverity]` |
| `replyMinRole` | (file only) | The lowest project role whose replies and questions get an answer: `guest`, `reporter`, `developer` (default), `maintainer` or `owner` |
| `approvalAllowed` | (file only) | Whether the Bot User may approve at all, default `false`. The ceiling on `approval.enabled` |
| `learningsAllowed` | (file only) | Whether Learnings work at all, default `false`. Experimental, see Learnings |
| `showAuthors` | (file only) | Shows Change Request authors in the web app, default `false`. Costs per person can count as employee monitoring: check your own rules first. See Web app, Authors |
| `learningCaps` | (file only) | `maxActive` (50) and `maxActiveBytes` (8192) on the active Learnings that reach one Project, its groups' included; `maxPending` (20) on the pending Learnings of one Project |
| `budgets` | (file only) | The caps of Budgets and failures below: `maxFiles` (300), `maxLines` (20,000), `maxBytes` (2,000,000), `maxTokens` (1,000,000), `maxCostUsd` (5) per Run; `replyMaxTokens` (500,000) per reply Run and `replyMaxTurns` (8) per discussion it answers; `rawDiffMaxBytes` (52,428,800) on the raw diff; `dailyCostUsd` (50) and `dailyTokens` (50,000,000) per Project; `monthlyCostUsd` and `monthlyTokens` per Project (no default: off); `hourlyRuns` (20) and `hourlyCostUsd` (20) per Change Request. Each key is optional |

Unknown keys are rejected. `databaseUrl` is required for every command except `runner`, which rejects it in production mode and requires `runnerSocket`. `worker` and `all` need `webhookSecret` once `forges` is not empty, and `publicUrl` once an entry registers webhooks. `crunch-it webhook` always needs `webhookSecret`. `crunch-it profile`, `crunch-it usage` and `crunch-it learnings` need only `databaseUrl`. Without `webhookSecret`, `api` and `all` serve no `/webhooks` route. `runDir` and `repoCacheDir` must not overlap, because the sweep removes every entry under `runDir` that no live Run owns. In a pod, point both at volumes; the defaults only suit development. `worker` and `all` run review Runs with `scenarioFile` when it is set, otherwise with `models`; with neither, or in `production` mode without `runnerSocket`, they start but fail every Run with the reason.

## Onboarding

A host allow-list names the Forge groups and Projects to review and which credential each uses:

```yaml
publicUrl: https://crunch-it.example.com
forges:
  - baseUrl: https://gitlab.example.com
    credentials:
      bot: { tokenEnv: GITLAB_BOT_TOKEN }
      reader: { tokenEnv: GITLAB_READ_TOKEN }
      data-bot: { tokenEnv: GITLAB_DATA_TOKEN }
    projects:
      - { project: team/app, credential: bot }
      - { project: team/legacy, credential: bot, registerWebhook: false }
    groups:
      - { group: platform, credential: bot, discoveryCredential: reader, includeSubgroups: true }
      - { group: data, credential: data-bot, includeSubgroups: true, groupWebhook: true }
```

A credential names the environment variable that holds the token, and `forge_credential` stores only that name. Archived projects are skipped. Subgroups are included only with `includeSubgroups: true` on the entry. Projects shared into the group from another namespace are included unless the entry sets `includeShared: false`; to keep one of them, list it under `projects`. Setting it later disables the shared Projects found before, like any Project removed from the allow-list. A Project named by a `projects` entry and also found through a group keeps the `projects` entry's settings. The `worker` (or `all`) runs onboarding at start and every 10 minutes, one replica at a time under a Postgres advisory lock. Each run stores the raw `GET /metadata` response and its version on `forge_instance`, reads the Bot User id and username from each credential's `GET /user`, creates or updates `project` rows, and registers a webhook again when it is gone from the Forge. If the allow-list cannot be read (a failed group or project lookup), the run disables nothing. Rotating a project access token keeps its Bot User on GitLab, so it needs only the new value in the environment variable.

- Webhooks carry a signing token in GitLab's `whsec_` plus base64 format (32 bytes). It is derived, not stored: HMAC-SHA256 keyed with the host master secret over `<forge instance id>:<project id>:<key version>`, where both ids are the service's own row ids. `deriveSigningToken` and `verifyWebhook` in `packages/core` implement it. Verification follows Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and rejects a timestamp more than 5 minutes off in either direction. The webhook URL is `<publicUrl>/webhooks/<project id>`, and the hook subscribes to merge request and comment events only. Verification uses that project's derived token only. GitLab never returns a signing token after creation, so deriving it avoids storing one. To rotate the master secret, move the old value to `webhookPreviousSecret`, set the new one with `webhookSecretVersion` one higher, roll it out, then run `crunch-it webhook sync`. The previous secret stays valid for verification: the receiver tries the current secret and version first, then the previous one, whatever version the project row holds. `crunch-it webhook sync` updates each registered hook in place (`PUT /projects/:id/hooks/:hook_id`, never delete and recreate) and records the version on the project, and for a project with `registerWebhook: false` the operator runs it after pasting the new token. Rotation is an operator command, not a background reconciler. `crunch-it webhook token <project>` prints the hook URL, the project's token under the current key version and the GitLab settings for manual setup (see Register a hook by hand), and exits with 1 for a project that is not onboarded.
- A manually registered webhook uses the same signing token (`crunch-it webhook token <project>`). The legacy secret token header is not supported (`docs/backlog.md`).
- Registering a webhook needs Maintainer role on GitLab. Reviewing needs only Developer. A `404` from the member lookup means the user is not a member. A failed fetch of `crunch-it-settings` or `.crunch-it.yml` (anything but a 404, which means the file is absent) fails the Run for retry, so a 502 never drops a tightening layer. A project can set `registerWebhook: false` so an operator registers the hook by hand and the Bot User keeps the lower role. When GitLab refuses to create a hook with `403`, the worker logs the error and the URL for a manual hook once, then treats the Project like `registerWebhook: false` until it restarts; any other failure is tried again on the next run. After giving the Bot User Maintainer, restart the worker. If you register the hook by hand instead, also set `registerWebhook: false`, or a later restart with Maintainer adds a second hook.
- Group discovery and reading `crunch-it-settings` can use a separate read-only credential (`discoveryCredential` on a group entry), because a project access token sees only its own project.
- A group entry with `groupWebhook: true` takes its Projects' events through one GitLab group webhook (Premium and Ultimate) instead of a hook per Project, so the Bot User can stay Developer and a new Project needs no hook. Its Projects get no Project hook and onboarding stores the group in `forge_group`, also while it has no Project yet. GitLab sends a group hook only for Projects in the group's own namespace tree, so a Project shared into the group from elsewhere is not covered: it keeps the entry's `registerWebhook` and needs its own hook, or stays out with `includeShared: false`. A group hook needs Owner on the group, so an operator registers it by hand (see Register a group hook by hand); the worker logs its URL like a manual Project hook. A new Project in the group is reviewed from the next onboarding run on (at most 10 minutes); events before that are ignored. Removing the entry disables the group, and its route answers `404`.
- A webhook for a Project not on the allow-list, for a disabled project, or whose payload names another project than its URL is rejected. Removing a project marks it disabled and stops its events. Removing a forge from `forges` disables all its projects the same way. It deletes the webhook only when `registerWebhook` is true. When the hook cannot be deleted, for example because the credential's environment variable is gone with the forge, the project is still disabled, the hook stays on the Forge with its id kept on the project row, and the onboarding run reports the error. Switching a project to `registerWebhook: false` forgets the hook the service registered, so `crunch-it webhook sync` does not try to update it with a token that may lack the Maintainer role. That hook stays on the Forge until the operator deletes it; delete it before switching back to `registerWebhook: true`, which registers a new one. Forges match by `baseUrl` without a trailing slash, and a forge left in `forges` without credentials counts as removed.

### Register a group hook by hand

For a group entry with `groupWebhook: true`, `crunch-it webhook token <group path>` prints the group hook's URL (`<publicUrl>/webhooks/groups/<group id>`, the service's own `forge_group` row id) and its signing token. That token is derived like a Project's, over a group scope, so it never matches a Project token. An Owner of the group adds it under the group's Settings > Webhooks with the same fields as a Project hook: the token in **Signing token**, **Secret token** empty, triggers **Merge request events** and **Comments**, SSL verification on.

The group route verifies the signature, then takes the Project from the payload. It stores the event only for an enabled Project that onboarding found through this group. An event for any other Project gets `200` and a reason (GitLab shows it in the hook's Recent events), so events crunch-it ignores on purpose never count towards GitLab disabling the hook. A Project's own hook still answers for a Project the group covers, but with `200` and stores nothing, so an old Project hook left in place does not review a change twice; delete it once the group hook works. `crunch-it webhook token <project>` for such a Project names its group, and `crunch-it webhook sync` records the new key version for groups too (the hook keeps working through the previous secret until an Owner pastes the new token).

### Register a hook by hand

For a project with `registerWebhook: false`, the worker logs at start, once per project, that it expects a hand-registered hook and at which URL; with a Developer role it cannot read hooks, so it makes no API call. `crunch-it webhook token <project>` prints what the hook needs:

- **URL**: `<publicUrl>/webhooks/<project id>`, where the id is the service's own project row id.
- **Signing token**: the printed `whsec_…` value. GitLab's **Secret token** field accepts the same value but sends it as a plain `X-Gitlab-Token` header, which crunch-it does not accept (GitLab marks it not recommended for new hooks). Leave Secret token empty. A delivery that carries `X-Gitlab-Token` and no `webhook-signature` gets `401 secret token sent, expected a signing token: …`, which GitLab shows in the hook's Recent events; the token's value is never compared or logged.
- **Triggers**: Merge request events and Comments. Keep SSL verification on.

GitLab disables a hook after four failed deliveries in a row, for one minute at first and up to 24 hours, and for good after 40. Once the fields are fixed, a test delivery from the hook's settings page re-enables it.

## Prompts and tone

- Internal prompts are versioned files in `apps/server/src/engine/prompts/`, not config.
- Any layer may add free-text `instructions`, appended to every prompt (review, walkthrough, reply), including a host-replaced one. Tone goes there. The default prompts are concise and direct. Each `review.pathInstructions` entry (`{ path: <glob>, instructions }`) whose glob matches a file in the reviewed diff (using the same glob rules as `review.ignoreGlobs`) is appended to the review and reply prompts, not the walkthrough.
- Built-in deterministic checklists (`security`, `database-migrations`, `api-contracts`, `concurrency-and-state`, `ci-and-docker`, `tests`) are automatically appended to the review and verify prompts (not the walkthrough) when matched by file globs or added diff lines; disable individual checklists per layer with `review.checklists.disable`. Project `review.instructions` and `review.pathInstructions` complement built-in checklists; disable a built-in checklist to replace it with your own instructions.
- Only the host may replace a whole prompt file, by path (`prompts`: `review`, `walkthrough`, and `reply`; `verify.md` is not host-replaceable). A full replacement could drop injection hardening or the output schema.
- `language` sets the language of bot output. Default English.

## Models

Roles: `review` (agent loop), `summary` (walkthrough and replies), `fallback` (both roles on a Run's last attempt). Each model call is stored with its Purpose (review, walkthrough or reply) and whether the fallback model answered it; the Status Comment's cost table shows both. Each takes either an OpenAI-compatible endpoint, `{ baseUrl, model, apiKeyEnv }` plus optional `contextWindow` and `maxTokens`, or a provider pi knows by name, `{ provider, model, apiKeyEnv }` plus an optional `baseUrl` (for example `{ provider: deepseek, model: deepseek-flash, apiKeyEnv: DEEPSEEK_API_KEY }`). Roles on the same named provider must use the same `apiKeyEnv` and `baseUrl`, because pi holds one key per provider. Each role also takes an optional `thinking` level (`off`, the default, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`), passed to pi as its reasoning level for that role's turns; pi clamps a level a named provider's model does not support, while an endpoint model is sent the configured level as is. Reasoning tokens are billed as output. Per-Project overrides stay inside host-set limits. The runner writes pi's `models.json` per Run; no model state persists between Runs. The `summary` role writes the Status Comment walkthrough in a fresh, tool-free session seeded with the diff and verified Findings after the `review` Run finishes; the Reviewer Guide and Learning proposals run as a follow-up turn in the `review` session, which has read the change. When `review.verify` is enabled (default `false`), candidate Findings from the review pass through a fresh-session verification pass on the `review` role (booked as Purpose `review`) before publishing; if verification fails or hits its turn reserve, unjudged Findings are kept with a notice.

The worker stores every model call as it streams in (`model_call`: role, model, uncached input, output, cached and cache-write tokens) and prices it from `prices` by the model name the endpoint reported. pi's own prices are not used. A call whose model has no price stores no cost and shows `n/a` in the Status Comment, and every total that includes it shows as a lower bound (`≥ $…`; priced totals show as `≈ $…`). The Status Comment's collapsed Run history lists each Run's tokens and cost with the Change Request's total, and the current Run's model calls with uncached input, output, cache read and cache write tokens.

## Context Ref

`context.ref` chooses where `AGENTS.md` and skills come from (ADR 0003): `target` (default) is the config ref; `head` is the merge request head; any other value names a branch. `head` and a named branch need the host's `allowedContextRefs`, are ignored with a notice on a Change Request from a fork, and make the Run comment-only unless the named branch is the config ref. The project file itself always comes from the config ref. Whether the target branch is protected or the default comes from `GET /projects/:id/repository/branches/:branch`, so wildcard and group rules count; when that call fails the Run fails for retry. An unprotected non-default target reads the config, `AGENTS.md` and skills from the default branch, and the Run only comments, with a notice in the Status Comment.

## Verdict and approval

Policy maps the Findings that stay open after a Review to its Verdict:

- `requested_changes` when an open Finding is at or above `review.requestChangesAt` (default `high`, so critical and high) and the adapter reports the instance as able to request changes: GitLab 19.1 or later, where `bulk_publish` takes `reviewer_state`. Elsewhere the Verdict is `reviewed`.
- `approved` when no open Finding is at or above `review.requestChangesAt`, `approval.enabled` is set by some layer and the host sets `approvalAllowed`, the Change Request is not from a fork and its author has at least Developer role (read from the live merge request and `members/all` when the Run starts).
- `reviewed` otherwise.

`approval.enabled` defaults to `false`, and command overrides cannot set it. An approval passes the head sha the Review covered. GitLab answers 409 when a push moved the head; the Review then skips the approval with a notice and completes. Every approving Run approves again unless the Bot User's approval still stands, because GitLab can reset approvals on a push. When the Verdict falls from approved, the Run unapproves before `bulk_publish`, so the new reviewer state is the last one set. A comment-only Run (ADR 0003) sends no reviewer state and never approves or unapproves. A failed Run leaves the reviewer state and the approval as they are.

The reviewer state a Run set is kept on the Change Request (`change_request.reviewer_state`). At the start of the next review Run, when it was `requested_changes` and GitLab shows something else (for example a Bot User below Developer, whose `requested_changes` GitLab stores as `reviewed`), the Status Comment says so and the Run sets its own state again.

## What gets reviewed

- Default ignore globs (`review.ignoreGlobs`) cover lockfiles and minified files: `pnpm-lock.yaml`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `bun.lock`, `bun.lockb`, `Cargo.lock`, `Gemfile.lock`, `composer.lock`, `poetry.lock`, `uv.lock`, `go.sum`, `*.min.js`, `*.min.css`, `*.map`. A glob without `/` matches the file name in any directory; one with `/` matches the path from the repository root. Wildcards skip dotfiles and dot directories, so ignoring `.eslintrc.js` takes a glob that starts with the dot, such as `.*.js`. Projects can add more. Ignored files are left out of the diff the model reads, and Findings on them are dropped. Size caps count after ignores, and a separate hard byte ceiling applies to the raw diff, so a huge ignored file cannot crash the worker.
- Automatic Runs (not explicit commands) skip draft merge requests, paused ones, authors in `autoReview.ignoreAuthors` (default: none, but dependency bots are common entries), and merge requests with a label in `autoReview.ignoreLabels` (default: `no-review`). The author and label filters run after the config is resolved and skip silently, with stop reason `ignored_author` or `ignored_label`. Change Requests from forks, or from authors below Developer role, get no automatic Run, and no setting turns that on. The worker checks the author's role when it claims the Run (stop reason `low_role_author`, a silent skip). A command from a Developer or above starts one.

## Budgets and failures

All caps live under the host-only `budgets` key.

- Per-Run caps on changed files, changed lines and diff bytes (`maxFiles`, `maxLines`, `maxBytes`), counted after ignore globs on the diff the agent reads, so an Incremental Review counts only its new hunks. A single minified file can pass a line cap and still blow the context, so bytes count. A file GitLab sends without a diff because it is over GitLab's own size limits (`collapsed` or `too_large`, as a 5 MB single-line file is on 19.6.2) gets its diff from the Run's checkout instead, and counts towards these caps like any other file. GitLab takes no diff position on such a file, so its Findings are posted as discussions that name the file and line. It is left out with a notice only when that diff is over `maxBytes` on its own or git shows it as binary. A review Run over a cap is skipped with a notice (stop reason `size_cap`); `full review` overrides these caps.
- A hard byte ceiling on the raw diff (`rawDiffMaxBytes`): the worker reads GitLab's compare responses only up to it and refuses the Run past it (stop reason `diff_too_large`, with a notice), without holding the rest in memory. `full review` does not override it.
- Per-Run caps on tokens and cost (`maxTokens`, `maxCostUsd`). The runner stops at the token cap; the worker prices each usage event as it streams in and stops the engine once the Run's cost passes `maxCostUsd`. Partial Findings are discarded and the Run ends as `budget_exceeded`, with the cap it reached as its error. Reply Runs have their own token cap, `replyMaxTokens` (500,000, or `maxTokens` when that is lower), and a turn cap per discussion they answer, `replyMaxTurns` (8): a Run that answers three notes gets 8 turns for each. Every model call counts all the tokens it reads, cached ones too, so a long conversation counts again on each turn. The tokens left are split evenly over the discussions still to answer. When one more turn fits, the model is told to answer with what it has and only `submit_reply` stays on. A reply Run stopped by a cap all the same still posts the replies it finished, and a short stop note in each discussion it did not reach that asks to mention the Bot User again.
- A daily cap per Project on the UTC day: `dailyCostUsd` over priced calls, and `dailyTokens` over the calls of unpriced models, so unpriced models are not unlimited.
- A monthly cap per Project on the UTC calendar month: `monthlyCostUsd` and `monthlyTokens`, counted the same way. Both are off unless set.
- Caps per Project and per group in the allow-list. A `projects` entry can set `budgets` with `dailyCostUsd`, `dailyTokens`, `monthlyCostUsd` and `monthlyTokens`; each replaces the global per-Project value for that Project, higher or lower, and a key it leaves out keeps the global value. A `groups` entry can set the same four keys as one cap on all Projects under the group together, plus caps for subgroups inside it:

  ```yaml
  forges:
    - baseUrl: https://gitlab.example.com
      credentials: { bot: { tokenEnv: GITLAB_BOT_TOKEN } }
      projects:
        - { project: team/busy-app, credential: bot, budgets: { dailyCostUsd: 150 } }
      groups:
        - group: platform
          credential: bot
          includeSubgroups: true
          budgets:
            monthlyCostUsd: 500
            subgroups:
              - { group: platform/backend, monthlyCostUsd: 200 }
  ```

  Both kinds of entry, and subgroups, can also set `replyMaxTokens` and `replyMaxTurns`. These are not added up over a group: each reply Run takes the value of its Project's entry, else of the nearest group that sets it, else the global one.

  A group's spend counts every Run on the same Forge whose Project path, as stored on the Run, starts with `<group>/`, so `platform-ops` does not count towards `platform` and a Project with the same path on another Forge does not count either. A group cap applies to every Project below the group, whether or not the entry has `includeSubgroups`. A `projects` entry matches its Project by id or by path, and paths and group names match in any case, as GitLab's do. A subgroup must lie inside its entry's group, and two `forges` entries for the same Forge are refused, so a cap is never dropped for the other entry. These keys are host-only like every budget: `.crunch-it.yml` and group settings Projects cannot set them.
- Group caps are soft. The check runs when a Run starts, without a lock across the group's Projects, so Runs that start at the same time in different Projects of one group can overshoot the cap by up to one Run's cost each.
- Caps per Change Request over the last hour: `hourlyRuns` Runs and `hourlyCostUsd` of cost, so repeated pushes cannot drain the budget. Only Runs that entered `running` and were neither skipped nor cancelled count towards `hourlyRuns`, so skipped and cancelled Runs never extend a lockout.
- Daily, monthly, group and hourly caps count every Run kind except `cleanup`, reply Runs included, so a stream of questions cannot bypass them, and a reached cap stops reply Runs too. A Run checks them before it starts, the Project's caps first, then each group outermost first, then the hourly caps. A refused Run is `skipped` with the stop reason of the cap it hit: `daily_cap`, `monthly_cap`, `group_daily_cap`, `group_monthly_cap` or `hourly_cap`. The notice names the cap and when it resets, and goes into the Status Comment, not a new comment. A Run already working finishes; only the next Run is refused.
- Failures retry at the Run level, `max_attempts` of 3, with a 15 second and then a 60 second delay, the last attempt on the `fallback` model. pi's own retry is off. `budget_exceeded` and cancelled Runs are never retried.
- Which failures retry: network errors, timeouts and model answers 408, 409, 429 and 5xx retry as above. A model answer 400, 401, 403 or 404 (`invalid_request_error`, `authentication_error`, `permission_error`, `not_found_error`) is permanent, since the same request fails the same way on every attempt: the Run ends as `failed` after that attempt. When `fallback` is set on another endpoint or with another key, the Run gets one more attempt, straight away on the fallback model; on the same endpoint and key it gets none. Endpoints compare by base URL, or provider name without one, and keys by the name of their variable, since the worker never sees key values: two variables holding the same key count as two keys, and that fallback attempt fails the same way. A failed walkthrough is the exception: after a successful review the Run completes and publishes its Findings without a walkthrough, whatever the walkthrough request was answered. A Forge error while publishing retries as described in `docs/data-model.md`.
- An error from a model request that ends the Run names the hop: role, model and endpoint host, then the endpoint's answer, for example `review model claude-sonnet-5-5 at 127.0.0.1:8090 answered 400: {"type":"error",...}`. On the fallback attempt the role is `fallback`.
- A failed attempt that is not the last shows the error in an existing Status Comment and says the Run tries again. A permanent failure shows a warning with the error and a hint to comment `@<bot> review`, and leaves the previous Verdict untouched. Failure notices only edit an existing Status Comment; a first Run that fails before Run start never creates one.

## Metrics

With `metricsPort` set, the `api` and `all` roles serve `GET /metrics` in the Prometheus text format on that port. The values come from Postgres on each scrape, not from in-process counters, so a restart resets nothing. A process runs the queries at most once per 15 seconds: concurrent scrapes share the result or wait for the running query.

Every `api` replica returns the same cluster-wide numbers, but each caches its own collection for up to 15 seconds, so two replicas can answer the same moment with values a few seconds apart. Scrape one stable target, such as a single pod picked by a label or a separate one-replica `api` Deployment for metrics, not a load-balanced Service: alternating scrapes between replicas can make a counter seem to go back and Prometheus count that as a reset. Do not scrape every pod and add them up with `sum()` either, which multiplies every value by the replica count; if you scrape every pod, deduplicate with `max()` over the pod label.

Labels `forge` (the Forge's base URL), `group` (the top-level group) and `project` (the Project's path) appear where noted; `metricsProjectLabels: false` drops `project` and sums its series per group. Run, token and cost series use the path the Run stored when it was created (`run.project_path`), so a Project that moves keeps its old series and counters never move between label sets. Findings use the Project's current path.

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `crunch_it_runs` | gauge | `kind`, `state`, forge, group, project | Runs in `queued`, `retry_wait`, `running` or `publishing` |
| `crunch_it_runs_unacknowledged_attention` | gauge | forge, group, project | Unacknowledged Runs needing attention (failed, budget exceeded, or refused by a cap) |
| `crunch_it_queue_due_runs` | gauge | none | Runs in `queued` or `retry_wait` whose start time has come |
| `crunch_it_queue_oldest_due_age_seconds` | gauge | none | How long the oldest due Run has been due; 0 with none |
| `crunch_it_findings` | gauge | `state` (`open`, `fixed`, `dismissed`), `severity`, `category`, forge, group, project | Findings by current state |
| `crunch_it_runs_finished_total` | counter | `kind`, `state`, `stop_reason` (`none` when unset), forge, group, project | Runs in a terminal state. Budget refusals are the stop reasons `daily_cap`, `monthly_cap`, `group_daily_cap`, `group_monthly_cap`, `hourly_cap`, `size_cap`, `diff_too_large` and `budget_exceeded` |
| `crunch_it_run_duration_seconds` | histogram | `kind`, forge, group, project | `finished_at - started_at` of every finished Run that started, cumulative over all time. A Run cancelled while queued never started and is left out. `started_at` is reset on each retry, so this is the duration of the last attempt |
| `crunch_it_model_calls_total` | counter | `model`, `purpose` (`review`, `walkthrough`, `reply`, `unknown`), `fallback` (`true`, `false`), forge, group, project | Model calls by model, Purpose and whether the fallback model answered |
| `crunch_it_model_tokens_total` | counter | `model`, `type` (`input`, `output`, `cache_read`, `cache_write`), `priced` (`true`, `false`), forge, group, project | Tokens of every model call; `input` is uncached input |
| `crunch_it_model_cost_usd_total` | counter | `model`, forge, group, project | Cost in USD of priced calls only; `crunch_it_model_tokens_total{priced="false"}` shows what it leaves out |
| `crunch_it_webhook_events_total` | counter | `kind`, `outcome`, forge | Processed webhook events by outcome (`ignored`, `scheduled`, `refused`, `command`, `failed`) |

`category` is free text from the model, so a prompt-injected Change Request could otherwise create any number of series. The exporter keeps the categories the review prompt names (`security`, `bug`, `performance`, `maintainability`, `style`) and reports every other value as `other`.

Finding precision, the share of Findings dismissed per category and Project, follows from the Findings gauge, for example `sum by (category) (crunch_it_findings{state="dismissed"}) / sum by (category) (crunch_it_findings)`. It is experimental: dismissing a Finding is a weak signal, because people also resolve threads they agree with but will not fix.

## Usage report

`crunch-it usage` prints cost and usage per Project and group from Postgres. It is read-only and needs only `databaseUrl`. Like every command it still loads and validates the host config at start, including the file named by `CRUNCH_IT_CONFIG`; to run it with `DATABASE_URL` alone, leave `CRUNCH_IT_CONFIG` unset.

```
crunch-it usage [--forge <baseUrl>] [--group <path> | --project <path>] [--since <date>] [--until <date>] [--by project|group|day|model|purpose] [--format table|csv|json]
```

- Each Run stores its Project's path when it is created (`run.project_path`), so a Project that moves to another group keeps its old Runs under the old path. A group matches a Run when the path starts with `<group>/`, so `platform-ops/app` is not part of `platform`. Paths are unique only per Forge: `--forge` is required whenever the selection matches Runs on more than one Forge, including when neither `--group` nor `--project` is given.
- The window is half-open, `[since, until)`, in UTC, over the Run's creation time. `--since` defaults to the first day of the current month, `--until` to now. Dates take ISO 8601: `2026-12-01` is midnight UTC, and a date-time needs `Z` or an offset (`2026-12-01T09:00:00+01:00`), because one without would be read in the host's time zone.
- Without `--by` the report is one total row. `--by group` splits by the next path segment below `--group`, or by top-level group without it; a Project directly in `--group` counts under its own path, so the rows add up to the total. `--by project` and `--by day` split by Project path and UTC day.
- Each row counts Runs by kind, by state and by stop reason where one is set (most `completed` Runs have none, so state is the main split; a `superseded` Run names the head check that saw a newer head: `head_not_in_merge_request`, `head_moved_before_drafts` or `head_moved_before_bulk_publish`, and none when a newer push replaced a Run waiting to retry); uncached input, output, cache read and cache write tokens and the cost of their model calls; the Findings those Runs first raised, by current state (open, fixed, dismissed: there is no timestamp for the change, so this is not "fixed in the window"); commands (command notes that asked for those Runs) and replies (reply Runs that completed). `pause` and `resume` start no Run and are not counted.
- Cost covers priced model calls. With any unpriced call in a row, `table` shows the cost as a lower bound (`≥ $…`) and `csv` and `json` set `cost_is_lower_bound`.
- `--by model` and `--by purpose` are a separate report over the model calls of the same Runs: one row per stored model name (two endpoints that report the same name are one row) or per Purpose (review, walkthrough, reply; `unknown` for old calls whose role was overwritten by the fallback model). Columns: `key`, `calls`, `calls_fallback` (calls the fallback model answered: a count, never a key, so a model configured as both `summary` and `fallback` stays one row), `runs` (Runs with a call in the row; one Run can use several models, so they do not add up to the total), the four token counts, `cost_usd` and `cost_is_lower_bound`. The costs add up to the total row of the same selection. Runs and Findings cannot be split by model, so these groupings leave them out. Every `--format` works.
- `csv` has one row per key and a fixed column set: `key`, one `runs_<kind>` per Run kind, one `runs_<state>` per Run state, one `stop_<reason>` per stop reason the service writes, `tokens_input`, `tokens_output`, `tokens_cache_read`, `tokens_cache_write`, `cost_usd`, `cost_is_lower_bound`, `findings_open`, `findings_fixed`, `findings_dismissed`, `commands`, `replies`, then the `stop_<reason>` columns of the three superseded head checks, which came later and go last so the earlier columns keep their places. `json` is an array of the same objects. `table` (the default) leaves out kind, state and stop reason columns that are zero in every row.

## Review output

Findings carry a short title, a severity (critical, high, medium, low, nit) and a category, with at most `review.maxFindings` per Review (default 20, the highest severities first). Findings below `review.minSeverity` (default `nit`, so none) are dropped. A Finding names a start line, an end line and a side (`old` or `new`). It may carry a suggested replacement of up to 10 lines (`review.suggestionMaxLines`), posted as a committable suggestion; suggestions apply to the `new` side only. `submit_finding` checks that every Finding anchors inside a diff hunk of the reviewed diff; if an anchor still misses at publish time (for example after the target branch moves), GitLab 18.6+ posts it as a discussion without a position, which stays a resolvable thread. A Finding note opens with one line: the severity icon (🔴 critical, 🟠 high, 🟡 medium, 🔵 low, ⚪ nit), the bold title, the severity and the category. A Review after a push checks every open Finding in a file the push changed, and the Status Comment says how many it found still open or could not check. When it finds one fixed, the note gets 🚀 in front, a `Fixed in <commit>` line at the bottom and loses its suggestion, and the thread is resolved. A Run staged before this note edit existed only resolves the thread and leaves the note as it is.

The Status Comment has no heading. Alerts appear only where the reader has to look: a note while a Run reviews, retries or publishes (the previous result stays below it), an important box for a skip or a notice, and a warning for a failure, with the error collapsed. Then come the newest Review's Verdict on one line (🛑 changes requested, ✅ approved or no concerns found, 👀 reviewed), a collapsed table of open Findings by severity with links to their threads, the Reviewer Guide, the walkthrough and the Run history. A small footer names the reviewed commit. Icons stay in the Verdict line and inside the collapsed sections, apart from the risk dot in the Reviewer Guide's summary line. Runs are numbered from 1 per Change Request in start order; queued and silently skipped Runs get no number, a skip with a notice keeps its number.

The Reviewer Guide is a collapsed table whose summary line carries effort and risk, so it helps while closed. The review model reports it once per Review with `submit_reviewer_guide`, for the whole change even on an incremental Review (`list_changed_files` lists every file of the merge request). Each row has its own switch, all on by default:

```yaml
statusComment:
  reviewerGuide:
    effort: true     # 1 (trivial) to 5 (very complex), with a reason
    risk: true       # low, medium or high, with a reason; information only, it never changes the Verdict
    focusFiles: true # up to 3 changed files to read first
    tests: true      # yes, partly or no: does the change test what it changes
labels:
  effort: false      # also set the merge request label review-effort::<1-5>
```

A row the model did not report is left out, and focus files are not asked when every changed file is ignored. With every row off the model is not asked, so the Run costs nothing extra. Reasons are written in `language`. A Review that re-evaluates without the engine keeps the last guide. The walkthrough and the guide always come from the Review whose Verdict the Status Comment shows, so a Run that is still going or failed shows the previous ones. `labels.effort` needs the `effort` row, because the label takes its level from it. With `labels.effort` on, each Review sets `review-effort::<effort>` and removes the other four effort labels; GitLab creates a missing label, which a Developer token may do (`docs/gitlab-behaviour.md`, Q24). On CE the `::` is part of the name, not a scoped label, so the Review removes the other levels itself. A transient Forge error retries the publish; any other error leaves the label alone with a notice.

## Commands and replies

`@<bot> review` (incremental), `@<bot> full review`, `@<bot> pause`, `@<bot> resume`, the Learning commands (see Learnings), and a plain question after the mention. A command is the first word after the mention, optionally followed by `key=value` overrides on the same line; any other text after the mention is a question. Mentions inside code spans and code blocks do not count. While an attempt of a command or reply Run works, the Bot User puts 👀 on the note that asked for it and takes it off when the attempt ends; a retry puts it back. Only members with at least Developer role on the Project can run commands, and a refusal goes to explicit commands only, once per user per Change Request per hour. An override the host does not allow, or a value the schema rejects, gets a refusal naming the key, under the same hourly limit. `pause` cancels queued and `retry_wait` automatic Runs and stops new ones until `resume`; explicit commands and replies still run. Both answer in the note's thread, like the Learning commands: `Paused: pushes no longer start a Review here. @<bot> review still works; @<bot> resume turns automatic Reviews back on.` and `Resumed: the next push starts a Review.`; a repeated `pause` or `resume` changes nothing and says so. The answer is stored on the event with the change and carries the command marker, so a retried note posts it once. While a Change Request is paused, the Status Comment starts with an important box, `Paused by @<user>. Pushes do not start a Review; comment @<bot> resume to turn it back on.`; `pause` and `resume` add and remove it in the existing Status Comment and leave the rest as the last Run wrote it, and create none. The automatic Runs skipped while paused stay out of the Run history; the box says why nothing happens.

A reply in a bot Thread needs no mention. A bot Thread is a discussion whose root note the Bot User wrote. It gets an answer only from a member with at least `replyMinRole` (host-only, so a project file cannot lower it); replies and questions from lower roles are ignored without a refusal. A reply in a bot Thread that mentions another person is treated as talk between humans and gets no answer. Replies and questions arriving within 10 seconds of each other are answered by one reply Run, one answer per discussion. Each discussion gets its own model session, which starts with that discussion only, so answers cannot mix up Threads; the agent can still look up the others when a note refers to them. An answer covers the notes that asked for the Run; a note written while the Run works gets its answer from the next one. A reply Run uses the `summary` model and may read the Run directory's `repo/`, with lower caps than a review (`replyMaxTurns` per discussion it answers, `replyMaxTokens` in all; a capped Run posts what it finished, see Budgets and failures), in the same runner as review Runs. Its model calls are recorded like any other Run's. When it ends, it rewrites only the Run history of an existing Status Comment, so the cost there counts it at once; it never creates one, and leaves the Verdict, Findings, Reviewer Guide and walkthrough as the last Review wrote them. The answer is the text the model hands to its `submit_reply` tool, once per discussion; text it writes around the call is never posted, so planning or a line such as "Here's the reply" cannot reach the thread. A reply Run whose model answers a discussion without calling `submit_reply` ends as `error` and posts nothing for that discussion. The discussion and this rule are appended after the reply prompt, also after a host's own `prompts.reply` template.

## Learnings (experimental)

A Learning is a rule from the team that later Runs follow, such as "raw SQL is fine in `migrations/`". The feature is an experiment: parts that do not prove useful get removed. Learnings live in Postgres, not in git (ADR 0006).

### Switch

Learnings work only when the host sets `learningsAllowed: true` and every layer that sets `learnings.enabled` sets it to `true` (the default). The layers merge with AND, unlike `approval.enabled`: a group or Project can turn Learnings off, and nothing below it can turn them back on. `learnings.enabled` cannot be a command override. Learning commands resolve the Project's effective config like a Run does, with the same Forge reads; a failed read retries the note. When Learnings are off a command gets the refusal "Learnings are disabled for this Project", or "on this instance" when the host does not allow them, and nothing is stored. No Learning then reaches a prompt and the agent proposes none.

### Commands

The mention and the command word are found as for other commands, ignoring code spans and blocks. The rule of `learn` is the raw note text after the command word, so code spans in it survive; it may span several lines and has at most 500 characters. Ids are written `12` or `#12`.

| Command | Role | Effect |
| --- | --- | --- |
| `@<bot> learn <rule>` | Developer | A Maintainer's rule is active at once, a Developer's is pending. Refused on a Change Request from a fork |
| `@<bot> learn accept <id>` | Maintainer | Makes a pending Learning of this Project active |
| `@<bot> learnings` | Developer | Lists the active and pending Learnings of the Project and its groups with ids; an active one not applied in 90 days is marked stale |
| `@<bot> forget <id>` | Maintainer | Disables one active or pending Learning of this Project; the CLI can enable it again |
| `@<bot> reset-learnings` | Maintainer | Disables every active and pending Learning of this Project under one reset id, and replies with the count and the id |

The role check comes first: below the required role a command is refused before any other reply. A malformed command (an empty or too long rule, `learn accept` or `forget` without one id) is refused, never treated as a question. Refusals (role, malformed command, an unknown id or one of another Project, fork, cap reached, Learnings disabled) count towards the hourly refusal limit. Answers to accepted commands do not, so `@<bot> learnings` followed by `@<bot> learn …` both get a reply. `learn`, `learn accept` and `forget` answer with the Learning and its new state. A pending Learning's answer spells out the command that confirms it: `Proposed Learning #12: … A Maintainer confirms it with @<bot> learn accept 12`. When the Forge has `oauth` and `publicUrl` is set, the answer, and a proposal from a Run, adds a link to the Learning in the web app. The answer is stored on the event in the transaction that changes the Learning, and every answer and refusal carries a marker checked before posting, so a retried note neither changes nor posts anything twice.

A pending Learning expires 30 days after it was created. Expiry is applied whenever Learnings are read (`learn`, `accept`, `learnings`, Run start), so there is no background job. A retried note posts the answer its first attempt stored, even if Learnings were turned off in between.

Besides these commands and the CLI below, the web app lists Learnings and lets a Maintainer create, edit, accept, disable and enable them, move a Project Learning to a group above its Project, and restore a reset (see Web app).

### Proposals from dismissed Findings

When a human with at least Developer role resolves a Finding's thread (dismisses it) on a Change Request that is not from a fork, the next review Run of that Change Request is offered the Finding (up to 10 per Run) and may propose one Learning from it with `propose_learning`, unless that Run finds the problem fixed. Thread sync records who dismissed the Finding; the Run checks that person's role. Each dismissed Finding is offered once, and yields at most one Learning. The proposal is pending: the Bot User replies in the Finding's Thread with the command that confirms it.

### Caps

`learningCaps` limits the active Learnings that reach one Project, group Learnings included (`maxActive`, `maxActiveBytes`), and the pending Learnings of one Project (`maxPending`). `learn`, `learn accept` and proposals check them under a lock on the Project row, after expiry, so two Change Requests cannot pass them at once. Past a cap, `learn` and `accept` are refused naming it, and a proposal is dropped with a notice in the Status Comment. Group Learnings are not capped; when they push a Project over the cap, a Run takes group Learnings first (outermost group first), then Project Learnings by oldest confirmation, up to the cap, and the Status Comment says how many were left out.

### Use in a Run

The active Learnings go into the review and reply prompts after `instructions`, marked as rules from the team with their ids. The agent reports the ones it followed with `report_applied_learnings`; the worker stores when each was last applied, and the Status Comment lists the Learnings a Review applied. The self-report is not exact, but good enough to find stale Learnings. Both tools are staged in the Run's plan like Findings and written while publishing, and a proposal's reply carries the marker `crunch-it:learning:<id>`, so a Run resumed after a crash neither inserts nor posts twice. The effective config hash of a Run includes the Learnings it used. A Run staged while Learnings were on but published after the host turned them off publishes no proposals and marks nothing applied; a proposal whose Learning was reset or accepted before the reply went out gets no reply.

### CLI

```
crunch-it learnings list|export (--project <path> | --group <path>) [--forge <baseUrl>]
crunch-it learnings add (--project <path> | --group <path>) [--forge <baseUrl>] <rule>
crunch-it learnings disable|enable <id>
crunch-it learnings restore --reset <id>
```

`list` prints, for a Project, the active and pending Learnings that reach it; for a group, the group's own Learnings in every state. `export` prints the owner's own Learnings in every state as JSON. `add` creates an active Learning; the CLI and the web app create group Learnings, a comment never does. A group Learning follows the group's current path on its Forge, matched at a `/` boundary, so a Project moved to another group gets the new group's Learnings. `restore` returns each Learning of a reset to its state before it; a pending one older than 30 days becomes expired, never active. `enable` and `restore` check the Project's caps like `learn` does (group Learnings stay uncapped): `enable` past a cap is refused, and `restore` leaves an active Learning that no longer fits disabled under its reset id, says how many, and can be run again once there is room. `--forge` is needed only when the path matches on more than one Forge.

## Web app

The `api` and `all` roles serve a web app at `publicUrl`. It shows spend by day and Project, each budget cap against what was spent today and this month, usage by Project, group or day with a CSV export, Finding precision, and the Learnings of the Projects the user can see and of the groups above them.

### Sign-in

People sign in with their Forge account over OAuth. Add an `oauth` key to the `forges` entry and create an application on the Forge:

```yaml
publicUrl: https://crunch-it.example.com
forges:
  - baseUrl: https://gitlab.example.com
    oauth:
      clientId: 0f3a…              # the application id
      clientSecretEnv: GITLAB_OAUTH_SECRET
      admins: [alice]              # see every enabled Project; optional
```

On GitLab: User settings (or Admin area) > Applications, scope `read_user` only, confidential, redirect URI `<publicUrl>/api/auth/callback/<provider id>`. The provider id is the Forge's base URL without its `https?://` scheme or trailing slashes, lowercased, with runs of non-alphanumeric characters collapsed to `-`, for example `gitlab-example-com` for `https://gitlab.example.com`; the sign-in page lists one button per Forge with `oauth`. `authSecret` is required once any entry has `oauth`.

Sessions live in Postgres (`auth_*` tables), so every `api` replica accepts them. The service keeps no Forge token: it drops the OAuth tokens as soon as the sign-in completes.

### What a user sees

The Bot User credential checks the user's membership in each enabled Project (`GET /projects/:id/members/all/:user_id`), so group and inherited memberships count. Reporter or higher sees a Project; the result is cached per user for 10 minutes and checked again at each sign-in. Changing a Project Learning (create, edit, accept, disable, enable, restore a reset) needs Maintainer on its Project and is checked against the Forge on every change. Changing a group Learning needs Maintainer on the group (`GET /groups/:path/members/all/:user_id`, with the Bot User credential of an enabled Project below it), cached like Project access for the list and checked again on every change. A group access token answers this; a project access token gets 403 on its private parent group (`docs/gitlab-behaviour.md`, Q25), and when the Bot User cannot see the group (403 or 404), only `admins` can change its Learnings. Moving a Project Learning to a group needs Maintainer on both. Names in `admins` see every enabled Project and may change every Learning; they match the Forge username in any case.

A Learning created in the web app is active at once, has source `web`, and counts towards the Project's caps like `learn`; a group Learning stays uncapped. Editing an active Project Learning checks the byte cap with the new text. Only an active Project Learning can move to a group, and only to a group above its Project; it then reaches every Project in that group. A group Learning is never pending: it can be disabled and enabled, not accepted. Restoring a reset follows `crunch-it learnings restore`.

The Overview lists the five Reviews (review and full review Runs) that completed last, and shows the three fullest budget caps; the Budget caps page (`/budgets`) lists every cap that applies to the viewer's Projects and groups, fullest first, 25 per page, filtered by scope (Projects or groups), by how full (any, 80% or more, reached) and by path. It reads the same `GET /api/overview`, whose spend per cap comes from one query.

The Usage page can be narrowed to one Project. Grouped by Project, group or day, its table shows 25 rows per page (the CSV export has every row); the model and Purpose tables stay whole, since a host has few models; the wide table shows input, output, cache read and cache write tokens; every token total there and in the model and Purpose tables (Usage, Change Request, Run) shows the same split on hover or keyboard focus, with the share of input-side tokens read from the cache. It also groups by Model and by Purpose (the model report of Usage report above); grouped by model, each row opens into its Purposes, and by Purpose into its models. A model without a price shows "no price" with its tokens and has no share of spend, which is a model's priced cost over all priced cost in the selection. With one Project selected, a cost per model card follows the table. The Overview has a Models card for this month: cost, share of spend and tokens per model, linking to Usage grouped by model. `GET /api/models?since&until&by=model|purpose|model_purpose[&project]` serves both.

The Change Requests page lists the Change Requests of the visible Projects with a Run created in the range (30 days by default), newest last Run first, or by cost, Runs, Findings or author. Their costs in the range add up to the Projects' spend on Usage for the same range, because both select Runs by Project and `run.created_at`. Each row shows the title and `!iid` (only `!iid` when no title is stored), the Project, the state (`unknown` when only comments were received), the Runs in the range, the published Findings those Runs first raised, the cost in the range, the total cost of all its Runs and when its last Run was created. Filters (Project, state, range, a title search) and sorting live in the URL; filtering, sorting and paging (25 rows) happen in Postgres.

Silent skips (a draft, a paused Change Request, a fork, an author below Developer, an ignored author or label; see `docs/data-model.md`) leave no trace on the Forge, and the web app hides them too: they count nowhere on Overview, Usage and the Project page, a Change Request with nothing else in the range is not listed, and the Runs page leaves them out of Finished. A Change Request's own page still lists all its Runs. The Silent skips toggle on Change Requests and Runs (`silent=true` in the URL and the API) shows them again, and a stop reason filter for one of them shows those Runs. The Usage export follows the page; `crunch-it usage` counts every Run.

#### Authors

With `showAuthors: true` the Change Requests table gets an author column, sortable, and Change Requests and Usage an author filter, applied to everything on the page: totals, the daily chart, the table, models and Purposes, and Finding precision. The Runs page has the same filter on Finished; Running and Waiting always show the whole queue. Only Maintainers and admins see authors, checked per Project: a Reporter's rows show a dash. While a filter is active, the numbers cover only the Projects where the viewer is Maintainer, and the page says so. "unknown" filters the Change Requests with no known author (`author=(unknown)` in the API). Sorting by author uses only the authors the viewer may see; others sort last, as if unknown, so the order reveals none. The Overview ranks no authors. With the setting off the web app shows no author and the API rejects an `author` parameter; `GET /api/me` reports the setting, `GET /api/authors?since&until` lists the authors of the viewer's maintained Projects. The author is who opened the Change Request, stored whatever the setting says (see `docs/data-model.md`). `crunch-it usage` does not change.

A Project page shows the spend of the last 30 days, the caps that apply, its Change Requests, its ten newest Runs, cost per model and Purpose and Finding precision. A Change Request page shows its total cost, cost per model and Purpose, its Runs and its Findings by state, with a link to the merge request on the Forge, built from the Forge's base URL, the Project's current path and the `iid`. A Run page shows its kind, what triggered it (the kinds of its comment triggers; without any, a Change Request event, or a merge or close for a cleanup Run), state, stop reason, attempts, when it was created, when its last attempt started and finished and that attempt's duration (`run.started_at` is overwritten by each attempt), the Findings it raised first and its cost per model and Purpose. Only Maintainers and admins see a Run's raw error; on a Run that ended `completed`, `skipped`, `cancelled`, `superseded` or `budget_exceeded`, or that is running again, it is labelled as the error of an earlier attempt, because `run.error` is never cleared. A Project, Change Request or Run the user cannot see answers 404, like one that does not exist. Project names on Overview and Usage link to the Project page.

A Maintainer or admin also sees the Project's effective settings (`GET /api/projects/:id/settings`): every layer key with its description and allowed values, the value a Run on the default branch would resolve, and the layer it comes from (default, host, a group's `crunch-it-settings`, or the project file). Appended keys list each layer's part; `learnings.enabled` names the layer that turned it off. A key a host switch keeps from taking effect (`approvalAllowed`, `webAllowed`, `learningsAllowed`, `allowedContextRefs`) says so, and a key in `commandOverrides` is marked as one a command can change for a Run. Notices of ignored files, links to each settings file (marked when absent), model names by role and the names of prompts the host replaces follow; no endpoint, key or host path is shown. It reads the files from the Forge on each request, with the same code a Run uses, so a Change Request into another protected branch can read a different project file. A failed read shows an error, never partial settings.

The Runs page shows what runs, what waits and what finished. Running and Waiting refresh every 5 seconds while the tab is visible (no push channel). A Run counts as running while its state is `running` or `publishing` and its Change Request's lease has not expired; it shows its Change Request, kind, state, elapsed time and cost so far, and, to Maintainers and admins only, the worker's hostname (the first part of `change_request.lease_owner`). The queue spans every Forge, so Runs of Projects the user cannot see, disabled Projects and other Forges included, count towards positions and totals but appear only as numbers ("3 Runs from other Projects ahead", "1 more in other Projects"), for admins too. A waiting Run shows its reason:

- waiting for a worker, with its position: `claimNext` could claim it now. Positions follow the claim order, from the same SQL definition the scheduler uses (`apps/server/src/scheduling/queue.ts`). Only the first claimable Run of a Change Request has one; the others wait behind it.
- worker lost, will be picked up again: `running` or `publishing` with an expired lease. Such Runs come first.
- collecting more events (the coalescing window is open), retrying after an error, or publishing again after a Forge error: each shows when its `not_before` comes. The last error of a Run waiting to retry is shown to Maintainers and admins only.
- blocked by another Run on the same Change Request, which it names, or by a worker holding the Change Request's lease.

The waiting time of a due Run counts from `not_before`, and for a lost worker from `lease_expires_at`. The page does not count workers: idle ones leave no trace in Postgres. Finished Runs are listed newest first (by creation), 25 per page, with filters for Project, state, stop reason, range (7 days by default) and `attention` in the URL. `attention` selects Runs in state `failed` or `budget_exceeded`, or with stop reason `daily_cap`, `monthly_cap`, `group_daily_cap`, `group_monthly_cap` or `hourly_cap`. A Maintainer of the Run's Project, or an admin, acknowledges such a Run once it is handled (`POST /api/runs/:id/acknowledge`, `DELETE` to take it back), on the Run page or for all shown Runs on the Runs page. The role is read live from the Forge before the change, as for Learnings, so a demoted Maintainer is refused at once; when the Forge does not answer, the change is refused with 503. The acknowledgement holds for everyone: the Run leaves `attention` and the Overview's card, and `acknowledged` next to `attention` in the URL (`/runs?attention=true&acknowledged=true`, the Acknowledged toggle beside Needs attention) lists the acknowledged Runs with who acknowledged them and when; without `attention` it has no effect. A later Run that needs attention is a new Run and shows again.

The Overview opens with the Runs of the last 7 days that need attention and are not acknowledged (the newest five, linking to the Runs page with `attention` set; hidden when there are none) and a queue card: running Runs, Runs ready to start and the oldest wait over the whole queue. Ready to start and oldest wait are `crunch_it_queue_due_runs` and `crunch_it_queue_oldest_due_age_seconds` (Metrics), from the same code. Spend figures and the daily chart follow, then spend by Project and budget caps beside the models and pending Learnings.

Finding precision (experimental) lists the published Findings of the range per category: open, fixed, dismissed, and the share dismissed. It counts Findings by the Run that first raised them, the same window as usage, and leaves out pending and retired ones. A dismissal (a resolved thread) is a weak signal: people resolve threads for many reasons, so a high share hints at a noisy category rather than proving it.

Usage and caps count only the Projects the user sees. A group cap is listed when the user sees a Project under the group, with the spend of the whole group.

Changing requests must come from `publicUrl`'s origin; others are refused with 403.

### Development

`mise run web:demo` serves the app on a seeded database with a fake GitLab that signs everyone in as `@ada`, at `http://localhost:8090`. `mise run web:dev` starts Vite with hot reload and proxies `/api` to `CRUNCH_IT_API` (default `http://localhost:8080`), for example a running demo started with `CRUNCH_IT_DEMO_PUBLIC_URL=http://localhost:5173 mise run web:demo`, so its sign-in and origin check expect the Vite origin: `CRUNCH_IT_API=http://localhost:8090 mise run web:dev`. One demo runs at a time; a second refuses to start while the first holds its database.

