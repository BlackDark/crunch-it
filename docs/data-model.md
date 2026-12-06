# Data model sketch

PostgreSQL, Drizzle. Names follow `GLOSSARY.md`. This is a sketch to guide the first schema, not a final migration. Column lists show what each table needs to answer, not every column.

## Tables

| Table | Holds | Key columns |
| --- | --- | --- |
| `forge_instance` | One configured Forge | kind, base URL, detected capabilities (version, tier, reviewer state support) |
| `forge_credential` | A token the worker uses on a Forge | forge instance, secret reference (never the secret), Bot User id. GitLab project access tokens each have their own bot user, so the id belongs to the credential |
| `project` | A reviewed repository | forge instance, credential, external id, path, default branch, webhook id, enabled |
| `change_request` | One MR or PR | project, iid, source and target branch, head sha, state, paused, draft, last reviewed sha, status comment id, reviewer state we last set |
| `event` | Raw inbound webhook, kept for replay | project, change request, kind, payload, received at, coalesce key, delivery id (unique per forge instance), processed at |
| `run` | One execution for one Change Request | change request, kind (review, full review, reply, ask), state, cancel requested at, lease owner and expiry, base sha, head sha, Pi Profile id, effective config hash, started and finished at, error |
| `review` | What a Run published | run, head sha, verdict, posted at |
| `finding` | An issue a Review raised | change request, fingerprint, severity, category, path, anchor, state (open, fixed, dismissed), first review, last seen head sha, forge discussion and note ids |
| `thread` | A Forge discussion | change request, Forge discussion id, finding (null for human threads), resolved by |
| `model_call` | One model request in a Run | run, role, model, input, output and cached tokens, cost, priced flag |
| `profile_spec` | A version of the Pi Profile spec | hash, packages with exact pins and integrity hashes, author, created at, active |
| `job` | Queue rows (pg-boss owns its own tables) | n/a |

## Run states

`queued` then `running` then `publishing` then `completed`, or `cancelled` or `failed` from any earlier state.

- A newer push sets `cancel_requested_at` on a review Run that has not reached `publishing`. The pod that owns the Run learns of it through Postgres `LISTEN/NOTIFY` and falls back to polling the row every few seconds.
- The move from `running` to `publishing` is one conditional update that fails if cancellation was requested. After it succeeds the Run finishes publishing and any newer push queues the next Run.
- Reply and ask Runs are never cancelled by a push.
- A Run holds a lease: a row with an owner, an expiry and a heartbeat, plus a fencing number. Every state change and every Forge write checks that the lease is still its own. A pod that loses its lease kills its child and stops. A session advisory lock alone is not enough, because a pooled or dropped connection releases it silently.

## Invariants

- At most one active Run per Change Request across all pods, enforced by the lease.
- A Finding is unique per Change Request and fingerprint among open and dismissed Findings. A fixed Finding that comes back creates a new open Finding, and the old one stays as history.
- The fingerprint is the file, the enclosing symbol or a normalised code anchor, the category, and an occurrence index for repeats in one scope.
- A dismissed Finding stays dismissed until the code under its anchor changes materially, meaning its normalised hunk hash changes.
- A Finding in a file the Run did not touch is never marked fixed by inference. The agent must report each open Finding in touched files as still open or fixed through `resolve_finding`.
- `last_reviewed_sha` moves only after a Review is published. A failed Run leaves it, the Verdict and the reviewer state untouched.
- Our notes carry a hidden marker: `crunch-it:finding:<fingerprint>` on inline notes and `crunch-it:status` on the Status Comment. A note is ours only if the credential's Bot User wrote it.
- `model_call.cost` is null when the model has no price. Sums over such rows are lower bounds.

## Publishing is not atomic

A publish is many Forge calls followed by database writes, and `bulk_publish` does not document a response body with ids. So publishing is written to survive a crash at any point:

1. Delete the Bot User's leftover unpublished draft notes on the Change Request.
2. Skip any Finding whose marker already appears in a Bot-authored discussion.
3. Create draft notes, then publish them.
4. Read the discussions back and store each Finding's discussion and note ids.
5. Create or update the Status Comment, finding an existing one by its marker before creating a new one.

A retry after a crash therefore repairs state instead of duplicating threads.

## What is not stored

Forge tokens (environment or Kubernetes Secrets), model API keys, and anything pi writes during a Run.
