# Configuration

Schema lives in `packages/core` as Zod, with a generated JSON Schema for editor completion. Format: YAML. File name `.crunch-it.yml`.

## Layers, lowest to highest

1. Built-in defaults.
2. Host config (file and environment). Secrets come from environment or Kubernetes Secrets.
3. Group settings Project (one per Forge group).
4. Project file, read from the Context Ref.
5. Per-command overrides (limited keys).

Keys with security or cost impact are host-only: model endpoints and keys, price table, auto-approve ceiling, Context Ref permissions, budgets, the `web.enabled` ceiling, scenario mode. Lower layers may only tighten these, never loosen them.

## Prompts and tone

- Internal prompts are versioned files in the package, not config.
- Any layer may add free-text `instructions`, appended to the prompts. Tone goes there. The default prompts are concise and direct.
- Only the host may replace a whole prompt file, by path. A full replacement could drop injection hardening or the output schema.
- `language` sets the language of bot output. Default English.

## Models

Roles: `review` (agent loop), `summary` (walkthrough and replies), `fallback`. Each takes any OpenAI-compatible endpoint or a named provider. Per-Project overrides stay inside host-set limits. The runner writes pi's `models.json` per Run; no model state persists between Runs.

## Budgets and failures

Per-Run caps on changed files and lines, tokens and cost; a daily cost cap per Project. A Change Request over the size cap is skipped with a notice, and `full review` overrides the size cap. A failed Run retries twice, once on the fallback model. A permanent failure shows an alert in the Status Comment and leaves the previous Verdict untouched.

## Review output

Findings carry a severity (critical, high, medium, low, nit) and a category. Fixes up to 10 lines (configurable) are posted as committable suggestions. The Status Comment carries a walkthrough. Projects can add path instructions, ignore globs and a minimum severity.

## Commands

`@<bot> review` (incremental), `@<bot> full review`, `@<bot> pause`, `@<bot> resume`, and a plain question after the mention. Replies in a bot Thread need no mention. Only members with at least Developer role on the Project can run commands.
