# Configuration

Schema lives in `packages/core` as Zod, with a generated JSON Schema for editor completion. Format: YAML. File name `.crunch-it.yml`.

## Layers, lowest to highest

1. Built-in defaults.
2. Host config (file and environment, see Host config below). Secrets come from environment or Kubernetes Secrets.
3. Group settings Project: a Project named `crunch-it-settings` in the Forge group an allow-list entry names, with `.crunch-it.yml` read from its default branch through the repository files API. A project in a subgroup looks in its own group, then each parent group up to the allow-list entry, and the nearest one wins. Reading it may need a separate credential (see Onboarding).
4. Project file, read from the config ref (ADR 0003): the target branch when it is protected or the default branch, otherwise the default branch. Never the merge request head.
5. Per-command overrides: only `@<bot> review` and `@<bot> full review` accept them, as `key=value` pairs after the command, limited to keys the host marks overridable (for example `minSeverity`).

Keys with security or cost impact are host-only: model endpoints and keys, price table, auto-approve ceiling, Context Ref permissions, budgets, the `web.enabled` ceiling and web tool list, scenario mode. Lower layers may only tighten these, never loosen them. `context.ref` is host-permitted and applies only to `AGENTS.md` and skills.

## Host config

`hostConfigSchema` in `packages/core` validates it, and `apps/server/src/host-config.ts` loads it. The YAML file named by `CRUNCH_IT_CONFIG` is read first, then environment variables override its keys. An invalid value stops the process at start with a message naming the key.

| Key | Environment | Values |
| --- | --- | --- |
| `mode` | `CRUNCH_IT_MODE` | `production` (default) or `development` |
| `databaseUrl` | `DATABASE_URL` | `postgres://` or `postgresql://` URL |
| `port` | `CRUNCH_IT_PORT` | Listen port; defaults per role (`docs/deployment-options.md`) |
| `publicUrl` | `CRUNCH_IT_PUBLIC_URL` | Base URL the Forge sends webhooks to |
| `webhookSecret` | `CRUNCH_IT_WEBHOOK_SECRET` | Master secret for webhook signing tokens, at least 32 characters |
| `webhookSecretVersion` | `CRUNCH_IT_WEBHOOK_SECRET_VERSION` | Key version of `webhookSecret`, default 1 |
| `webhookPreviousSecret` | `CRUNCH_IT_WEBHOOK_PREVIOUS_SECRET` | The master secret before the last rotation, valid as version `webhookSecretVersion - 1` |
| `forges` | (file only) | The allow-list, see Onboarding |
| `repoCacheDir` | `CRUNCH_IT_REPO_CACHE_DIR` | Absolute path of the repo cache, default `<tmpdir>/crunch-it/repos` |
| `repoCacheMaxAgeDays` | `CRUNCH_IT_REPO_CACHE_MAX_AGE_DAYS` | Remove a clone unused for this many days, default 7 |
| `repoCacheMaxSizeGb` | `CRUNCH_IT_REPO_CACHE_MAX_SIZE_GB` | Remove the least recently used clones while the cache is larger, default 20 |
| `repoCacheSweepMinutes` | `CRUNCH_IT_REPO_CACHE_SWEEP_MINUTES` | Interval of the cache and Run directory sweep, default 60 |
| `runDir` | `CRUNCH_IT_RUN_DIR` | Absolute path under which each Run gets its directory, default `<tmpdir>/crunch-it/runs` |
| `models` | (file only) | `review` and `summary`, each `{ baseUrl, model, apiKeyEnv }` plus optional `contextWindow`, `maxTokens` and `cost`; `apiKeyEnv` names the variable holding the key |
| `scenarioFile` | `CRUNCH_IT_SCENARIO_FILE` | Absolute path of a scenario file; `development` mode only. The worker replays it as the model and every Review is marked simulated |

Unknown keys are rejected. `databaseUrl` is required for every command except `runner`, which rejects it in production mode. `worker` and `all` need `webhookSecret` once `forges` is not empty, and `publicUrl` once an entry registers webhooks. `crunch-it webhook` always needs `webhookSecret`. Without `webhookSecret`, `api` and `all` serve no `/webhooks` route. `runDir` and `repoCacheDir` must not overlap, because the sweep removes every entry under `runDir` that no live Run owns. In a pod, point both at volumes; the defaults only suit development. `worker` and `all` run review Runs with `scenarioFile` when it is set, otherwise with `models`; with neither, or in `production` mode until the runner container exists (#17), they start but fail every Run with the reason.

## Onboarding

A host allow-list names the Forge groups and Projects to review and which credential each uses:

```yaml
publicUrl: https://crunch-it.example.com
forges:
  - baseUrl: https://gitlab.example.com
    credentials:
      bot: { tokenEnv: GITLAB_BOT_TOKEN }
      reader: { tokenEnv: GITLAB_READ_TOKEN }
    projects:
      - { project: team/app, credential: bot }
      - { project: team/legacy, credential: bot, registerWebhook: false }
    groups:
      - { group: platform, credential: bot, discoveryCredential: reader, includeSubgroups: true }
```

A credential names the environment variable that holds the token, and `forge_credential` stores only that name. Archived projects are skipped. Subgroups are included only with `includeSubgroups: true` on the entry. A Project named by a `projects` entry and also found through a group keeps the `projects` entry's settings. The `worker` (or `all`) runs onboarding at start and every 10 minutes, one replica at a time under a Postgres advisory lock. Each run stores the raw `GET /metadata` response and its version on `forge_instance` (#7 interprets it), reads the Bot User id and username from each credential's `GET /user`, creates or updates `project` rows, and registers a webhook again when it is gone from the Forge. If the allow-list cannot be read (a failed group or project lookup), the run disables nothing. Rotating a project access token keeps its Bot User on GitLab, so it needs only the new value in the environment variable.

- Webhooks carry a signing token in GitLab's `whsec_` plus base64 format (32 bytes). It is derived, not stored: HMAC-SHA256 keyed with the host master secret over `<forge instance id>:<project id>:<key version>`, where both ids are the service's own row ids. `deriveSigningToken` and `verifyWebhook` in `packages/core` implement it. Verification follows Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and rejects a timestamp more than 5 minutes off in either direction. The webhook URL is `<publicUrl>/webhooks/<project id>`, and the hook subscribes to merge request and comment events only. Verification uses that project's derived token only. GitLab never returns a signing token after creation, so deriving it avoids storing one. To rotate the master secret, move the old value to `webhookPreviousSecret`, set the new one with `webhookSecretVersion` one higher, roll it out, then run `crunch-it webhook sync`. The previous secret stays valid for verification: the receiver tries the current secret and version first, then the previous one, whatever version the project row holds. `crunch-it webhook sync` updates each registered hook in place (`PUT /projects/:id/hooks/:hook_id`, never delete and recreate) and records the version on the project, and for a project with `registerWebhook: false` the operator runs it after pasting the new token. Rotation is an operator command, not a background reconciler. `crunch-it webhook token <project>` prints a project's token under the current key version for manual setup, and exits with 1 for a project that is not onboarded.
- A manually registered webhook uses the same signing token (`crunch-it webhook token <project>`). The legacy secret token header is not supported (`docs/backlog.md`).
- Registering a webhook needs Maintainer role on GitLab. Reviewing needs only Developer. A `404` from the member lookup means the user is not a member. A failed fetch of `crunch-it-settings` or `.crunch-it.yml` (anything but a 404, which means the file is absent) fails the Run for retry, so a 502 never drops a tightening layer. A project can set `registerWebhook: false` so an operator registers the hook by hand and the Bot User keeps the lower role.
- Group discovery and reading `crunch-it-settings` can use a separate read-only credential (`discoveryCredential` on a group entry), because a project access token sees only its own project.
- A webhook for a Project not on the allow-list, for a disabled project, or whose payload names another project than its URL is rejected. Removing a project marks it disabled and stops its events. It deletes the webhook only when `registerWebhook` is true.

## Prompts and tone

- Internal prompts are versioned files in the package, not config.
- Any layer may add free-text `instructions`, appended to the prompts. Tone goes there. The default prompts are concise and direct.
- Only the host may replace a whole prompt file, by path. A full replacement could drop injection hardening or the output schema.
- `language` sets the language of bot output. Default English.

## Models

Roles: `review` (agent loop), `summary` (walkthrough and replies), `fallback`. Each takes any OpenAI-compatible endpoint or a named provider. Per-Project overrides stay inside host-set limits. The runner writes pi's `models.json` per Run; no model state persists between Runs. The `summary` role also writes the Status Comment walkthrough after the `review` Run finishes.

## What gets reviewed

- Default ignore globs cover lockfiles and generated or minified files (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `*.min.js`, `*.map`, and similar). Projects can add more. Size caps count after ignores, and a separate hard byte ceiling applies to the raw diff, so a huge ignored file cannot crash the worker.
- Automatic Runs (not explicit commands) skip draft merge requests, paused ones, authors in `autoReview.ignoreAuthors` (default: none, but dependency bots are common entries), and merge requests with a label in `autoReview.ignoreLabels` (default: `no-review`). Change Requests from forks, or from authors below Developer role, get no automatic Run. A command from a Developer or above starts one.

## Budgets and failures

- Per-Run caps on changed files, changed lines, diff bytes, tokens and cost. A single minified file can pass a line cap and still blow the context, so bytes count.
- The runner streams per-message usage and aborts the session when a cap is crossed. Partial Findings are discarded and the Run ends as `budget_exceeded`.
- A daily cost cap per Project on a UTC day. Where a model has no price, a daily token cap applies instead, so unpriced models are not unlimited. The notice goes into the Status Comment, not a new comment.
- Caps per Change Request per hour, as a number of Runs and an amount of cost, so repeated pushes cannot drain the budget. Daily and hourly caps count reply Runs too, so a stream of questions cannot bypass them. Only Runs that entered `running` count, so skipped and cancelled Runs never extend a lockout.
- A Change Request over the size cap is skipped with a notice. `full review` overrides the size cap but never the hard byte ceiling.
- Failures retry at the Run level, `max_attempts` of 3, with a 15 second and then a 60 second delay, the last attempt on the `fallback` model. pi's own retry is off. `budget_exceeded` and cancelled Runs are never retried.
- A permanent failure shows an alert in the Status Comment and leaves the previous Verdict untouched.

## Review output

Findings carry a severity (critical, high, medium, low, nit) and a category, with at most `maxFindings` per Review (default 20, the highest severities first). A Finding names a start line, an end line and a side (`old` or `new`). It may carry a suggested replacement of up to 10 lines (configurable), posted as a committable suggestion; suggestions apply to the `new` side only. A Finding outside the diff is posted as a discussion without a position, which stays a resolvable thread. The Status Comment carries a walkthrough. Projects can add path instructions, ignore globs and a minimum severity.

## Commands and replies

`@<bot> review` (incremental), `@<bot> full review`, `@<bot> pause`, `@<bot> resume`, and a plain question after the mention. Only members with at least Developer role on the Project can run commands, and a refusal goes to explicit commands only, once per user per Change Request per hour. A reply in a bot Thread needs no mention. It gets an answer only from a member with at least Developer role (configurable, host-only and tighten-only, so a project file cannot lower it); replies from lower roles are ignored without a refusal. A comment that mentions another person is treated as talk between humans and gets no answer. Answers to replies and questions may read the Run directory's `repo/`, with a low turn and token cap, in the same runner as review Runs.
