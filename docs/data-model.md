# Data model sketch

PostgreSQL, Drizzle. Names follow `GLOSSARY.md`. This is a sketch to guide the first schema, not a final migration. Column lists show what each table needs to answer, not every column.

## Tables

| Table | Holds | Key columns |
| --- | --- | --- |
| `forge_instance` | One configured Forge | kind, base URL, Bot User id, detected capabilities (version, tier, reviewer state support) |
| `project` | A reviewed repository | forge instance, external id, path, default branch, webhook id, enabled |
| `change_request` | One MR or PR | project, iid, source and target branch, head sha, state, paused, last reviewed sha, status comment id, reviewer state we last set |
| `event` | Raw inbound webhook, kept for replay | project, change request, kind, payload, received at, coalesce key, processed at |
| `run` | One execution for one Change Request | change request, kind (auto, review, full review, reply, ask), base sha, head sha, status, Pi Profile id, effective config hash, started and finished at, error |
| `review` | What a Run published | run, head sha, verdict, forge review reference, posted at |
| `finding` | An issue a Review raised | change request, fingerprint, severity, category, path, anchor, state (open, fixed, dismissed), first review, last seen head sha |
| `thread` | A Forge discussion | change request, Forge discussion id, finding (null for human threads), resolved by |
| `model_call` | One model request in a Run | run, role, model, input, output and cached tokens, cost, priced flag |
| `profile_spec` | A version of the Pi Profile spec | hash, packages with exact pins, author, created at, active |
| `job` | Queue rows (pg-boss owns its own tables) | n/a |

## Invariants

- At most one active Run per Change Request across all pods. A Postgres advisory lock keyed by the Change Request id enforces it.
- A Finding is unique per Change Request and fingerprint. A new Review updates `last_seen_head_sha` for a Finding it sees again and never posts a second Thread for it.
- A dismissed Finding stays dismissed until the code under its anchor changes materially.
- `last_reviewed_sha` moves only after a Review is published. A failed Run leaves it, the Verdict and the reviewer state untouched.
- Our notes are identified by the Bot User id plus a small hidden marker. A note written by anyone else is never trusted as ours.
- `model_call.cost` is null when the model has no price. Sums over such rows are lower bounds.

## What is not stored

Forge tokens (environment or Kubernetes Secrets), model API keys, and anything pi writes during a Run.
