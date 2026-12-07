# Data model sketch

PostgreSQL, Drizzle. Names follow `GLOSSARY.md`. This is a sketch to guide the first schema, not a final migration. Column lists show what each table needs to answer, not every column.

## Tables

| Table | Holds | Key columns |
| --- | --- | --- |
| `forge_instance` | One configured Forge | kind, base URL, raw version and metadata as detected (the adapter interprets them) |
| `forge_credential` | A token the worker uses on a Forge | forge instance, secret reference (never the secret), role it was granted, Bot User id and username. GitLab project access tokens each have their own bot user, so these belong to the credential |
| `project` | A reviewed repository | forge instance, credential, external id, path, default branch, webhook id, `registerWebhook`, webhook auth mode (signed or legacy), signing key version, legacy secret reference, enabled |
| `change_request` | One MR or PR | project, iid, author id, is fork, source and target branch, head sha, state, paused, draft, last reviewed sha, last reviewed target branch, status comment id, reviewer state we last set, lease owner, lease expiry, lease epoch |
| `event` | Raw inbound webhook, kept for replay | project, change request, kind, payload, received at, delivery id (unique per project), processed at, outcome (ignored, scheduled, refused, command, failed), claimed by, claim expiry, attempts, not before |
| `run` | One execution for one Change Request | change request, kind (review, full review, reply, ask, cleanup), explicit flag, inherited overrides, state, attempt, max attempts, publish attempts, not before, max wait at, cancel requested at, bulk published at, base sha, head sha, plan, stop reason, Pi Profile id, effective config hash, started and finished at, error |
| `review` | What a Run published | run, head sha, verdict, posted at |
| `finding` | An issue a Review raised | change request, fingerprint, severity, category, message, path, start and end line, side, anchor, hunk hash, state (pending, open, fixed, dismissed, retired), first review, last seen head sha, forge discussion and note ids |
| `thread` | A Forge discussion | change request, Forge discussion id, finding (null for human threads), resolved by |
| `model_call` | One model request in a Run | run, role, model, input, output and cached tokens, cost, priced flag |
| `profile_spec` | A version of the Pi Profile spec | claimed by and claim expiry while building (heartbeat, so a restarted builder reclaims it), hash, packages with exact pins, resolved integrity hashes, status (pending, building, ready, failed), build error, active, author, created at |
| `profile_artifact` | Metadata of a built profile | spec hash, sha256, size in bytes |
| `profile_artifact_chunk` | The tarball, in pieces | spec hash, chunk index, data (`bytea`, about 4 MB each), deleted with its artifact |

Profiles are stored as chunked `bytea`, not Postgres large objects. Large objects leak when a row is deleted, are awkward in Drizzle, and break under transaction pooling.

There is no external queue library. PostgreSQL is the queue (ADR 0001).

## Scheduling and coalescing

- Merge request events: storing the event and scheduling its Run happen in one transaction. Note events only store the event (`processed_at` null) and send a `NOTIFY`, because ingress cannot tell a reply in a bot thread from a comment between humans and must not trust the commenter's role. A worker consumes unprocessed Note events: it checks thread ownership and the author's role, and then, in one transaction that sets `processed_at`, ignores the note, runs `pause` or `resume` (a pause cancels queued automatic Runs), records the refusal, or upserts the Run. Ingress upserts the `change_request` row from both merge request and note payloads, so every event has a change request even for a merge request opened before onboarding. A user below Developer role can therefore never change a queued Run.
- Note events are claimed one at a time per Change Request, in order: a worker locks the `change_request` row (`FOR UPDATE SKIP LOCKED`) and claims its oldest unprocessed Note event only if that event is unclaimed or its claim expired and its `not_before` is due, so a later note never overtakes an earlier one that is waiting for a retry. It then makes its Forge calls outside the transaction. The final commit is fenced with `WHERE processed_at IS NULL AND claimed_by = me AND attempts = mine`, so a worker whose claim expired cannot apply `pause`, `resume` or a Run twice. A Forge error releases the claim with a backoff. A permanent error (a 4xx such as a deleted discussion or user) or `max_attempts` ends the event with outcome `failed`, so one bad note never blocks the Change Request. Thread ownership comes from the `thread` table, and when the table has no row yet (a reply that arrives between `bulk_publish` and the readback) from the discussion on the Forge, whose root note must be authored by the Bot User. A refusal carries the marker `crunch-it:refusal:<event id>`, is checked for before posting, and the event is marked processed (outcome `refused`) only after the post succeeded. The hourly refusal limit counts refused events.
- Scheduling a Run: the transaction upserts the one queued Run per Change Request and kind class (three classes: review and full review, reply and ask, cleanup), sets `not_before` to now plus the coalescing window (sliding), and caps it at `max_wait_at`. The `explicit` flag is sticky (`existing OR incoming`), so a push after `@bot review` on a draft or paused Change Request does not turn the queued Run back into an automatic one. This avoids lost events and any race between an insert and an enqueue.
- Review Runs and reply or ask Runs have separate queued rows, so a push never absorbs a question.
- Precedence inside one queued row: `full review` beats `review`, and a command pulls `not_before` earlier with `LEAST`, never later. A later push never downgrades a queued `full review` or drops its overrides.
- A worker claims a due Run and takes the Change Request's lease in one transaction (`FOR UPDATE SKIP LOCKED` over the Run joined to its `change_request`). A `queued` Run is claimable only when the Change Request has no Run in `running`, `publishing` or `retry_wait`, so an expired active Run is always settled first (see Lease). If the lease is busy, the Run stays queued and its `not_before` is not moved. Releasing a lease sends a `NOTIFY`, so a waiting Run starts at once instead of waiting for the next poll.
- `LISTEN/NOTIFY` wakes idle workers, and a short poll covers missed notifications.
- Retries back off: 15 seconds, then 60 seconds. A Run waiting to retry is in `retry_wait` with its own `not_before`, not back in `queued`, so a retry never collides with the queued row that a push or reply created in the meantime.

## Lease

One lease per Change Request lives on the `change_request` row (owner, expiry, epoch), and a partial unique index allows at most one Run in `running` or `publishing` per Change Request. "One active Run per Change Request" is a property of the table, not of luck.

- Acquire with a conditional update that bumps the epoch, only if the lease is free or expired. Heartbeat extends it. Before every state change and every Forge write the pod checks that the epoch is still its own. When renewal fails or the remaining lease margin falls below a threshold, the pod aborts its in-flight Forge requests, stops the Run's runner process and stops.
- A reaper handles expired leases. An expired `publishing` Run is resumed first, from its stored plan, up to a cap on `publish attempts`, before any other Run on that Change Request can start. An expired `running` Run goes to `retry_wait` with `attempt` plus one, or ends `cancelled` if cancellation was requested, or `failed` when attempts are used up. The reaper is part of the claim path: it takes the lease first and works through, in this order, expired `publishing`, expired `running`, due `publishing` (free lease, `not_before` reached after a transient Forge error), due `retry_wait`, due `queued`, so two replicas never reap or resume the same Run, and the Status Comment alert for a Run that exhausts its attempts is written by the lease holder. Queuing a newer review Run moves a `retry_wait` review Run of that Change Request to `superseded` in the same transaction, because the new one covers the newer head and must not wait behind a dead Run. The queued Run inherits the superseded Run's `explicit` flag, `full review` kind and command overrides, so a push after a failed `full review` does not downgrade it. This covers pods killed by `SIGKILL` or the OOM killer.
- Forge writes cannot be fenced by Postgres, so a stale pod could still land one more write after its lease expires. Markers make sequential retries safe. They cannot stop a paused pod from landing a write at the same moment another pod does, which is why the pod aborts requests as soon as it loses the lease margin, and why the publishing steps read before they write.

## Run states

`queued`, `retry_wait`, `running`, `publishing`, `completed`, and the end states `skipped`, `cancelled`, `superseded`, `failed`, `budget_exceeded`.

- `skipped` covers a Run that decided not to review. A silent skip (draft, paused, ignored author or label, fork or low-role author) leaves no comment and never creates or edits the Status Comment. A noticed skip (size cap, budget cap) writes a notice into the Status Comment.
- A newer push sets `cancel_requested_at` on a review Run that has not reached `publishing`. The owning pod learns of it through `LISTEN/NOTIFY` with a polling fallback.
- The move from `running` to `publishing` is one conditional update that fails once cancellation was requested. In that same transaction the Run stores its plan: the new Findings (inserted as `pending` rows with no discussion id yet, each naming the Finding it replaces if any; a `pending` Finding is excluded from the Verdict and from the uniqueness rule). A Finding that a 4xx downgrades to positionless is marked so in the plan before `bulk_publish`, the Findings to resolve, the walkthrough, the Verdict, and for reply and ask Runs the reply text per discussion. After the update succeeds, the Run finishes publishing and any newer push queues the next Run.
- Reply and ask Runs are never cancelled by a push.
- A transient Forge error (5xx, 429) during `publishing` releases the lease and sets `not_before` on the Run. The claim path resumes a due `publishing` Run before any `retry_wait` or `queued` Run, after a backoff that honours `Retry-After`, instead of burning `publish attempts` in seconds (default cap: 5 attempts).
- `bulk_published_at` is set on the Run as soon as `bulk_publish` succeeds. From then on the Run never ends as `superseded`. It completes the remaining steps, skipping only what the new head makes impossible (for example approval), so published threads are always recorded. A stale head before `bulk_publish` ends the Run as `superseded`.
- Whenever a Run ends without completing (`superseded`, `failed`, `budget_exceeded`, `cancelled`) its plan rows are reconciled: a `pending` Finding whose marker exists on the Forge becomes `open` with the discussion id read back from it (the Finding it replaces turns `retired` in the same transaction), and one with no marker is deleted and the Finding it would have replaced is untouched. Every Run kind reconciles pending Findings of its Change Request first. If the Forge cannot be read, the rows stay `pending` and the next Run reconciles them before it does anything else. Unposted rows therefore never block a fingerprint or make a Run request changes for a thread that does not exist.
- `budget_exceeded` and `cancelled` Runs are never retried. Other failures retry up to `max_attempts` (`docs/config.md`).
- `merge` and `close` cancel every Run that has not reached `publishing` (including reply and ask Runs) and queue one `cleanup` Run under the Change Request's lease. It deletes leftover draft notes on the Forge after any `publishing` Run has finished. Run directories are removed by the worker that owns them when its Run exits, and by the startup and timer sweep, because Run directories live on one pod's disk and another replica cannot delete them.
- On `SIGTERM` a worker stops claiming Runs and lets a Run in `publishing` finish. For every other active Run it stops the child process and, in one transaction, releases the lease and moves the Run to `retry_wait` with `not_before` now and `attempt` unchanged (or to `cancelled` if cancellation was requested), then sends `NOTIFY`. A held Note event claim is released without counting an attempt. A graceful shutdown therefore costs no retry budget and never leaves a Run `running` without a lease.

## Invariants

- A Finding is unique per Change Request and fingerprint among open and dismissed Findings. A fixed Finding that comes back creates a new open Finding with a new id, and the old one stays as history. A dismissed Finding whose hunk hash changes materially stays `dismissed` while its replacement is `pending`, and becomes `retired` in the same transaction that makes the replacement `open`. A human unresolving the thread of a `fixed` Finding reopens it only when no open or dismissed Finding with the same fingerprint exists; otherwise the old row stays as history.
- The fingerprint is the file, the enclosing symbol or a normalised code anchor, the category, and an occurrence index for repeats in one scope.
- A dismissed Finding stays dismissed until the code under its anchor changes materially, meaning its normalised hunk hash changes. A human unresolving a thread the bot marked fixed turns the Finding back to open.
- A Finding in a file the Run did not touch is never marked fixed by inference. For each open Finding in touched files, the agent reports still open or fixed through `resolve_finding`. A Finding the agent does not report stays open.
- `last_reviewed_sha` moves only after a Review is published. A failed Run leaves it, the Verdict and the reviewer state untouched. A change of target branch forces a Full Review.
- An incremental Review covers only changes that are part of the merge request's own diff (`base_sha..head_sha`) and changed since the last review. Merging the target branch into the source branch brings in commits that are not part of the MR diff, and those are excluded.
- Our notes carry a hidden marker as the last line: `crunch-it:finding:<finding id>` on Finding notes, `crunch-it:status` on the Status Comment and `crunch-it:reply:<run id>:<discussion id>` on replies. The Finding id, not the fingerprint, keeps a recurring Finding from being mistaken for its old thread. A note is ours only if the credential's Bot User wrote it, and a marker counts only on the last line. The sanitiser removes every HTML comment and every `crunch-it:` string from model-written text before the adapter appends its own marker, so a prompt-injected model cannot plant a marker.
- `model_call.cost` is null when the model has no price. Sums over such rows are lower bounds. Usage is stored as it streams in, so an aborted Run still counts against caps.

## Publishing is not atomic

A publish is many Forge calls followed by database writes, and `bulk_publish` does not document a response body with ids. The Run's stored plan makes every step safe to repeat after a crash:

1. Fetch the merge request's current `diff_refs`. If they are null (GitLab is still computing the diff), wait briefly and read again. If `head_sha` differs from the Run's head and `bulk_published_at` is null and no marker of this Run exists on the Forge, end the Run as `superseded` now. Otherwise check every Finding's path, side and lines against the hunks of `base_sha..head_sha`. A Finding that cannot be anchored (a line outside any hunk, an old-side line that is not in the MR diff) is posted without a position instead.
2. If `bulk_published_at` is set, or step 1 or 3 finds a marker of this Run on the Forge (then store `bulk_published_at` now), skip steps 2 and 4 completely and continue at step 5. Otherwise delete the Bot User's leftover unpublished draft notes on the Change Request.
3. Skip any planned Finding whose marker already appears in a Bot-authored discussion.
4. Create draft notes for Findings on diff lines (a Finding whose draft note fails with a 4xx while the head did not move joins the step 5 list instead of being posted now, so nothing public appears before `bulk_publish`), then call `bulk_publish` with the reviewer state, even when there are no drafts, if #15 shows that clears a previous request for changes. Store `bulk_published_at` straight after it succeeds. A 4xx on a draft note triggers a fresh read of the merge request: if its head moved, end the Run as `superseded`; otherwise that Finding joins the step 5 list.
5. Post every planned Finding whose marker is not on the Forge yet and that has no draft note as a discussion without a position, so it stays a resolvable thread.
6. Read the discussions back and store each Finding's discussion and note ids, turning `pending` Findings `open`.
7. Resolve the discussions of fixed Findings, by discussion id, so a thread a human replied in resolves whole.
8. Approve or unapprove according to the Verdict. A conflict here skips approval and leaves the rest done.
9. Update the Status Comment with the walkthrough from the plan, finding an existing one by its marker before creating a new one.
10. Advance `last_reviewed_sha` and mark the Run `completed`.

A review command on a change request with no new commits still reads thread state, re-evaluates the Verdict and updates the reviewer state, so a human dismissing the last blocking Finding and asking for a review lifts the block.

Reply and ask Runs follow the same pattern: the plan holds the reply text per discussion, and a resumed Run posts only the replies whose marker is not yet on the Forge. A reply to a standalone comment (GitLab's default comment box creates an individual note, not a thread) may not accept a discussion reply (#15 question 20). The adapter then posts a plain note that quotes the trigger, and the marker check covers the merge request's notes, not only one discussion.

`cleanup` Runs are exempt from skip rules, budgets and caps, and never create or edit the Status Comment. A `reopen` cancels a queued `cleanup`.

The Status Comment is also updated when a Run starts (running state, written only after the silent-skip checks have passed) and when it ends as cancelled, skipped, superseded, failed or `budget_exceeded`, so it never claims a Run is in progress after it died.

## What is not stored

Forge tokens (environment or Kubernetes Secrets), model API keys, webhook signing tokens (derived from a host secret, `docs/config.md`), and anything pi writes during a Run.
