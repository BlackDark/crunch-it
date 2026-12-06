# Configuration

Schema lives in `packages/core` as Zod, with a generated JSON Schema for editor completion. Format: YAML. File name `.crunch-it.yml`.

## Layers, lowest to highest

1. Built-in defaults.
2. Host config (file and environment). Secrets come from environment or Kubernetes Secrets.
3. Group settings Project: a Project named `crunch-it-settings` at the root of the Forge group, with `.crunch-it.yml` read from its default branch.
4. Project file, read from the Context Ref.
5. Per-command overrides: only `@<bot> review` and `@<bot> full review` accept them, as `key=value` pairs after the command, limited to keys the host marks overridable (for example `minSeverity`).

Keys with security or cost impact are host-only: model endpoints and keys, price table, auto-approve ceiling, Context Ref permissions, budgets, the `web.enabled` ceiling and web tool list, scenario mode. Lower layers may only tighten these, never loosen them.

## Onboarding

A host allow-list names the Forge groups and Projects to review, and which credential each uses. The service creates `project` rows from it, registers a webhook with a signing token on each Project, and checks the registration periodically. Manually registered webhooks are accepted. A webhook for a Project not on the allow-list is rejected.

## Prompts and tone

- Internal prompts are versioned files in the package, not config.
- Any layer may add free-text `instructions`, appended to the prompts. Tone goes there. The default prompts are concise and direct.
- Only the host may replace a whole prompt file, by path. A full replacement could drop injection hardening or the output schema.
- `language` sets the language of bot output. Default English.

## Models

Roles: `review` (agent loop), `summary` (walkthrough and replies), `fallback`. Each takes any OpenAI-compatible endpoint or a named provider. Per-Project overrides stay inside host-set limits. The runner writes pi's `models.json` per Run; no model state persists between Runs. The `summary` role also writes the Status Comment walkthrough after the `review` Run finishes.

## Budgets and failures

- Per-Run caps on changed files, changed lines, diff bytes, tokens and cost. A single minified file can pass a line cap and still blow the context, so bytes count.
- The runner watches pi's per-message usage and aborts the session when a cap is crossed. Partial Findings are discarded and the Run ends as `budget_exceeded`.
- A daily cost cap per Project on a UTC day. Where a model has no price, a daily token cap applies instead, so unpriced models are not unlimited. The notice goes into the Status Comment, not a new comment.
- A cap per Change Request per hour, so repeated pushes cannot drain the budget.
- Change Requests from forks, or from authors below Developer role, get no automatic Run by default. A command from a Developer or above starts one.
- A Change Request over the size cap is skipped with a notice, and `full review` overrides the size cap.
- Retries happen once, at the Run level: a failed Run retries twice, the second time on the `fallback` model. pi's own retry is off. `budget_exceeded` and cancelled Runs are never retried.
- A permanent failure shows an alert in the Status Comment and leaves the previous Verdict untouched.

## Review output

Findings carry a severity (critical, high, medium, low, nit) and a category. A Finding may carry a suggested replacement of up to 10 lines (configurable), posted as a committable suggestion. A Finding on a line outside the diff is posted as a plain note, since GitLab only attaches suggestions to diff lines. The Status Comment carries a walkthrough. Projects can add path instructions, ignore globs and a minimum severity.

## Commands

`@<bot> review` (incremental), `@<bot> full review`, `@<bot> pause`, `@<bot> resume`, and a plain question after the mention. Only members with at least Developer role on the Project can run commands, and a refusal goes to explicit commands only, once per user per Change Request per hour. A reply in a bot Thread needs no mention, except that a comment that mentions another person is treated as talk between humans and gets no answer. Answers to replies and questions may read the worktree, with a low turn and token cap.
