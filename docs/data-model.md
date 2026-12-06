# Data model sketch

PostgreSQL, Drizzle. Names follow `GLOSSARY.md`. This is a sketch to guide the first schema, not a final migration. Column lists show what each table needs to answer, not every column.

## Tables

| Table | Holds | Key columns |
| --- | --- | --- |
| `forge_instance` | One configured Forge | kind, base URL, detected capabilities (version, tier or unknown, reviewer state support) |
| `forge_credential` | A token the worker uses on a Forge | forge instance, secret reference (never the secret), role it was granted, Bot User id. GitLab project access tokens each have their own bot user, so the id belongs to the credential |
| `project` | A reviewed repository | forge instance, credential, external id, path, default branch, webhook id, register webhook flag, enabled |
| `change_request` | One MR or PR | project, iid, source and target branch, head sha, state, paused, draft, last reviewed sha, status comment id, reviewer state we last set, lease owner, lease expiry, lease epoch |
| `event` | Raw inbound webhook, kept for replay | project, change request, kind, payload, received at, delivery id (unique per forge instance), processed at |
| `run` | One execution for one Change Request | change request, kind (review, full review, reply, ask), state, attempt, max attempts, not before, max wait at, cancel requested at, base sha, head sha, plan, stop reason, Pi Profile id, effective config hash, started and finished at, error |
| `review` | What a Run published | run, head sha, verdict, posted at |
| `finding` | An issue a Review raised | change request, fingerprint, severity, category, path, start and end line, side, anchor, state (open, fixed, dismissed), first review, last seen head sha, forge discussion and note ids |
| `thread` | A Forge discussion | change request, Forge discussion id, finding (null for human threads), resolved by |
| `model_call` | One model request in a Run | run, role, model, input, output and cached tokens, cost, priced flag |
| `profile_spec` | A version of the Pi Profile spec | hash, packages with exact pins, resolved integrity hashes, status (pending, building, ready, failed), build error, active, author, created at |
| `profile_artifact` | A built profile | spec hash, tarball (Postgres large object) |

There is no external queue library. PostgreSQL is the queue (ADR 0001).

## Scheduling and coalescing

- Storing an event and scheduling its Run happen in one transaction. The transaction upserts the one queued Run per Change Request and kind class, sets `not_before` to now plus the coalescing window (sliding), and caps it at `max_wait_at`. This avoids lost events and any race between an insert and an enqueue.
- Review Runs and reply or ask Runs have separate queued rows, so a push never absorbs a question.
- A worker claims a due Run with `SELECT ... FOR UPDATE SKIP LOCKED`, then takes the Change Request's lease. `LISTEN/NOTIFY` wakes idle workers, and a short poll covers missed notifications.
- A Run whose Change Request is leased by another Run waits (it stays queued, with its `not_before` pushed back) and does not burn an attempt.

## Lease

One lease per Change Request lives on the `change_request` row (owner, expiry, epoch), which makes "one active Run per Change Request" a property of the table, not of luck.

- Acquire with a conditional update that bumps the epoch, only if the lease is free or expired. Heartbeat extends it. Before every state change and every Forge write the pod checks that the epoch is still its own. A pod that loses its lease kills its child and stops.
- A reaper requeues Runs whose lease expired: a Run in `running` goes back to `queued` with `attempt` plus one, or to `failed` when attempts are used up. A Run in `publishing` resumes from its stored plan. This covers pods killed by `SIGKILL` or the OOM killer.
- Forge writes cannot be fenced by Postgres, so a stale pod could still land one more write in the instant after its lease expires. Every publishing step is idempotent through markers (below), so that write does no harm.

## Run states

`queued`, `running`, `publishing`, `completed`, and the end states `cancelled`, `superseded`, `failed`, `budget_exceeded`.

- A newer push sets `cancel_requested_at` on a review Run that has not reached `publishing`. The owning pod learns of it through `LISTEN/NOTIFY` with a polling fallback.
- The move from `running` to `publishing` is one conditional update that fails once cancellation was requested. In that same transaction the Run stores its plan: the new Findings with their ids, the Findings to resolve, and the Verdict. After the update succeeds, the Run finishes publishing and any newer push queues the next Run.
- Reply and ask Runs are never cancelled by a push.
- A 4xx from the Forge because the head moved while publishing ends the Run as `superseded`; the next Run covers the new head. It is never retried as is.
- `budget_exceeded` and `cancelled` Runs are never retried. Other failures retry up to `max_attempts` (`docs/config.md`).
- On `SIGTERM` a worker stops claiming Runs, lets a Run in `publishing` finish, and releases the leases of the rest so another pod takes them.

## Invariants

- A Finding is unique per Change Request and fingerprint among open and dismissed Findings. A fixed Finding that comes back creates a new open Finding with a new id, and the old one stays as history.
- The fingerprint is the file, the enclosing symbol or a normalised code anchor, the category, and an occurrence index for repeats in one scope.
- A dismissed Finding stays dismissed until the code under its anchor changes materially, meaning its normalised hunk hash changes. A human unresolving a thread the bot marked fixed turns the Finding back to open.
- A Finding in a file the Run did not touch is never marked fixed by inference. The agent must report each open Finding in touched files as still open or fixed through `resolve_finding`.
- `last_reviewed_sha` moves only after a Review is published. A failed Run leaves it, the Verdict and the reviewer state untouched. A change of target branch forces a Full Review.
- Our notes carry a hidden marker: `crunch-it:finding:<finding id>` on Finding notes and `crunch-it:status` on the Status Comment. The Finding id, not the fingerprint, keeps a recurring Finding from being mistaken for its old thread. A note is ours only if the credential's Bot User wrote it.
- `model_call.cost` is null when the model has no price. Sums over such rows are lower bounds. Usage is stored as it streams in, so an aborted Run still counts against caps.

## Publishing is not atomic

A publish is many Forge calls followed by database writes, and `bulk_publish` does not document a response body with ids. The Run's stored plan makes every step safe to repeat after a crash:

1. Fetch the merge request's current `diff_refs` and use them for every position. A local merge base drifts when the target advances.
2. Delete the Bot User's leftover unpublished draft notes on the Change Request.
3. Skip any planned Finding whose marker already appears in a Bot-authored discussion.
4. Create draft notes for Findings on diff lines, then call `bulk_publish` with the reviewer state, even when there are no drafts, if #15 shows that clears a previous request for changes.
5. Post Findings outside the diff as discussions without a position, so they stay resolvable threads.
6. Read the discussions back and store each Finding's discussion and note ids.
7. Resolve the discussions of fixed Findings, by discussion id, so a thread a human replied in resolves whole.
8. Approve or unapprove according to the Verdict.
9. Update the Status Comment, finding an existing one by its marker before creating a new one.
10. Advance `last_reviewed_sha` and mark the Run `completed`.

The Status Comment is also updated when a Run starts (running state) and when it is cancelled, skipped, or fails, so it never claims a Run is in progress after it died.

## What is not stored

Forge tokens (environment or Kubernetes Secrets), model API keys, webhook signing tokens (derived from a host secret, `docs/config.md`), and anything pi writes during a Run.
