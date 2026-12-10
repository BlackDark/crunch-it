# GitLab behaviour

Answers to the questions of #15, observed on GitLab CE 19.6.2 (`gitlab/gitlab-ce:19.6.2-ce.0`, revision `1d622aeef06`, `GET /metadata` reports `enterprise: false`, `plan: "free"`). The evidence is the spikes in `spikes/gitlab/` (`spikes/gitlab/README.md` says how to run them) and the webhook fixtures in `apps/server/src/test-support/gitlab/fixtures/`. Where the spike result needed explaining, the GitLab source inside the container (`/opt/gitlab/embedded/service/gitlab-rails`) was read too, and the file is named.

"Bot" below is a project access token with the Developer role unless stated otherwise. "Human" is a user acting through an impersonation token.

## Findings that change the design

These contradict or tighten `docs/data-model.md`, ADR 0002 or `docs/config.md`. The design docs are not changed yet; each item lists options.

1. A bad draft note position is never a 4xx, and the bot's draft vanishes on publish. `POST .../draft_notes` answers 201 for any position, including line 999 and a context line given with only `new_line`. On publish, GitLab fails to save the note and, because the author is a bot, deletes the draft instead of keeping it (`DraftNotes::PublishService#keep_failed_draft?` returns false for bots). Both `bulk_publish` and `PUT .../draft_notes/:id/publish` still answer 204, and no note appears (Q16). Publishing step 4 expects a 4xx on the draft note and moves the Finding to the step 5 list; that never happens, so the Finding is lost silently. Options: (a) after `bulk_publish`, treat every planned Finding whose marker is missing from the read-back as a step 5 Finding, also in the attempt that ran step 4; (b) validate each position locally against the diff's line codes before creating drafts, which step 1 already half does; (c) post Findings with `POST .../discussions` directly, which does answer 400 for a bad line, and give up the single batch. Recommended: (a) plus (b).
2. A push does not make GitLab reject old positions. A draft note or a direct discussion with the `diff_refs` from before a push is accepted (201) and published (204) as a `DiffNote` whose position keeps the old `head_sha`, so it is anchored to the diff version before the push (Q16). The step 4 rule "a 4xx on a draft note triggers a fresh read of the merge request" has nothing to trigger on. The only guard is the head check in step 1. Options: re-read the head straight before `bulk_publish` and end the Run as `superseded` if it moved; or accept that a push in that window yields outdated threads.
3. GitLab deletes `\r` before looking for quick actions, and a quick action after leading whitespace does not run. `Gitlab::QuickActions::Extractor#perform_regex` calls `content.delete!("\r")`, so `text\r/label ~x` becomes `text/label ~x` and runs nothing; `  /label ~x` also runs nothing (Q13). ADR 0002 says the opposite for both ("GitLab treats a bare `\r` as a line break", "a quick action after leading whitespace counts"). Neutralising these cases stays harmless, but normalising a bare `\r` to `\n` creates a line break GitLab would not see. Options: delete bare `\r` the way GitLab does, then neutralise; or keep `\r` to `\n` and accept that the sanitiser neutralises a few lines GitLab would leave alone. Either way, correct the two sentences in ADR 0002.
4. The quick action extractor follows CommonMark. It renders the note with the `quick_action` Banzai pipeline and looks for commands only in paragraphs, at column 0. Backtick and tilde fences, fences of four or more backticks, info strings, fences indented up to three spaces, indented code, HTML blocks, blockquotes, inline code and unclosed fences all stay inert (Q13). A fence indented inside a list item does not protect a column-0 line, because CommonMark ends the list item there. The ADR 0002 rule "skip only column-zero fences" is therefore safe, never too lax.
5. On CE, `requested_changes` does not block merging and the reviewer list holds one user. `reviewer_state=requested_changes` sets the reviewer state only; `detailed_merge_status` stays `mergeable` (`MergeRequest#create_requested_changes` is a no-op in CE). Only a reviewer slot that is empty lets the bot be added (Q6). `reviewer_ids` is cut to its first entry, so `[bot, human]` replaces the human. Never set `reviewer_ids`; let `bulk_publish` add the bot when the slot is empty.
6. Positionless draft notes publish as resolvable threads only from 18.6.0 on. The CHANGELOG entry "Fix Draft Notes API to create resolvable discussions" (merge request 210553) is under 18.6.0. On 19.6.2 they are resolvable (Q17). An older instance would turn positionless Findings published through drafts into notes nobody can resolve. Treat 18.6 as the lowest version for drafts without a position, or post those with `POST .../discussions`.

## Answers

### Q1. `bulk_publish` response

`POST /projects/:id/merge_requests/:iid/draft_notes/bulk_publish` with two pending drafts: status 204, empty body, no `content-type`. With `reviewer_state` and without drafts: also 204. An invalid `reviewer_state` (`approved`): 400 `{"error":"reviewer_state does not have a valid value"}`.

Consequence: ids come only from reading the discussions back, as step 6 already plans.

### Q2. Webhooks fired by publishing

`bulk_publish` of two drafts fired two Note Hooks (`action` `create`), one per note, and no Merge Request Hook. `bulk_publish` with `reviewer_state=requested_changes` fired one Merge Request Hook, `action` `update`, `changes.reviewers` with the bot's new `state` (fixture `merge-request-update-reviewer-state.json`). The `requested_changes` system note fired no Note Hook.

Consequence: every publish produces deliveries authored by the Bot User; ingress drops them by author as #3 plans.

### Q3. `reviewer_state` on CE

Accepted on CE 19.6.2; the parameter takes `requested_changes` and `reviewed`. Sequence on a merge request without reviewers, all 204:

| Call | `GET .../reviewers` afterwards | `detailed_merge_status` |
| --- | --- | --- |
| `bulk_publish` `requested_changes`, no drafts | bot `requested_changes` (bot added as reviewer) | `mergeable` |
| `bulk_publish` `reviewed`, no drafts | bot `reviewed` | `mergeable` |
| `bulk_publish` `requested_changes` | bot `requested_changes` | `mergeable` |

So `reviewed` replaces an earlier `requested_changes` in the reviewer state on CE. Whether it also lifts the merge block exists only on Premium (Q10). The API code clears the caller's requested changes before setting `reviewed` (`clear_requested_changes_on_review`, a no-op in CE, overridden in EE).

Lowest version: not determined. The container's docs carry no history note for `reviewer_state`, the 19.6.2 CHANGELOG has no entry naming it, and no older image was run. See "Not verifiable here".

Consequence: on CE the reviewer state is a label without merge effect; the Verdict still maps to it. Every `bulk_publish` that carries a `reviewer_state` writes a system note ("requested changes") and notifies the author, also when the state does not change, so publishing without drafts sends the state only when the Bot User's current state differs.

On CE 19.6.3, creating the first draft note of a review sets the author's reviewer state to `review_started` (`DraftNotes::CreateService#after_execute`), replacing `requested_changes`; deleting the last one sets `unreviewed`. `bulk_publish` without `reviewer_state` leaves the state as it is. A push does not change the Bot User's reviewer state: it stayed `requested_changes` for the 55 seconds observed after one. So a Review with drafts has to send its state again, and only a `bulk_publish` without drafts can skip an unchanged state (`apps/server/src/publishing/verdict.gitlab.test.ts`).

### Q4. Can the bot request changes?

On EE 19.6.2 Premium with a merge request approval rule, and again with a project approval rule, that requires one approval from the bot: `requested_changes` (204) blocked the merge (`detailed_merge_status: requested_changes`). `reviewed` lifted that block, but the status became `not_approved` because the rule still needed the approval. `POST .../approve` (201) satisfied the rule, and the status became `mergeable`. A bot named in an approval rule must approve; `reviewed` alone leaves the merge request blocked. A project rule added while a merge request is open applies to it but is not copied into its own rules (`GET .../merge_requests/:iid/approval_rules` stays empty).

A Developer bot can: `requested_changes` is stored and `POST .../approve` answers 201. A Reporter bot gets 403 on `approve`, and `bulk_publish` with `requested_changes` still answers 204 but stores `reviewed` (`UpdateReviewerStateService` with `fall_back_to_reviewed: true`). Approval rules do not exist on CE; the case with rules needs Premium.

Consequence: a Reporter credential never fails loudly; check the role, or read the reviewer state back, before claiming "changes requested" in the Status Comment.

### Q5. Quick actions in draft, published and summary notes

`/label ~x` ran in a published note, in a draft note (when published, not when created: the merge request had no labels after the drafts were created), and in the `bulk_publish` `note` summary. `/approve` in a bot note approved the merge request (`approved_by` lists the bot). What stops them is in Q13.

Consequence: every body the adapter sends, drafts and summary included, goes through the neutraliser.

### Q6. Adding the bot as reviewer next to a human

Merge request with bob as reviewer (`bob: unreviewed`):

| Request | Status | Reviewers afterwards |
| --- | --- | --- |
| `bulk_publish` `requested_changes` | 204 | bob only, bob unchanged |
| `bulk_publish` `reviewed` | 204 | bob only |
| `PUT .../merge_requests/:iid` `reviewer_ids: [bob, bot]` | 200 | bob only |
| `PUT ...` `reviewer_ids: [bot, bob]` | 200 | bot only, bob removed |
| bot note `/assign_reviewer @bot` | 202, `summary: ["Requested a review from @bot"]` | bob only |

Source: `MergeRequests::BaseService` keeps `reviewer_ids.first(1)` when `allows_multiple_reviewers?` is false, which `Project#allows_multiple_merge_request_reviewers?` always returns on CE. The quick action reports success without adding anyone.

On EE 19.6.2 Premium, with a human reviewer already set, the bot's `bulk_publish?reviewer_state=requested_changes` added the bot as a second reviewer with that state and kept the human (`unreviewed`). `reviewer_ids: [human, bot]` kept both. The adapter reads `GET .../reviewers` after `bulk_publish` either way (`publish-run.ts`), so it handles both tiers.

Consequence: matches the design. On CE, with a human reviewer, the bot is not added and the Review publishes without a reviewer state (the call still answers 204, so detect it by reading `GET .../reviewers`).

### Q7. Draft and target branch changes in the Merge Request Hook

Ready to draft: `action` `update`, `changes.draft: {previous: false, current: true}`, plus `changes.title`. Draft to ready: `changes.draft: {previous: true, current: false}`. Target branch: `changes.target_branch: {previous: "main", current: "release"}` with `changes.merge_status`. A push is `action` `update` with `object_attributes.oldrev` set and an empty `changes`; resolving the last thread is `update` with an empty `changes` and no `oldrev`. Close and reopen each send two deliveries: `action` `close` (or `reopen`) and a second `action` `update` with `changes.state_id`.

Consequence: classify on `action`, `oldrev`, `changes.draft` and `changes.target_branch` exactly as #3 lists; the extra `update` on close and reopen falls under "ignore".

### Q8. `refs/merge-requests/<iid>/head`

Exists right after the merge request is created and points at its head. After a push through the commits API, `git ls-remote` showed the new head within about 100 ms. In one run, `GET .../merge_requests/:iid` still returned the old `sha` and `diff_refs` after the ref had moved.

Consequence: fetching the ref is safe; when comparing heads, re-read the merge request until `diff_refs.head_sha` matches the pushed head, as step 1 does for null `diff_refs`. The repo cache does not count on the ref moving first: when the fetched ref does not contain the Run's head yet, it fetches the ref again after 0.25, 0.5, 1 and 2 s before it ends the Run `superseded` with the stop reason `head_not_in_merge_request`.

### Q9. Approval with `sha` and pushes

`POST .../approve` with the current `sha`: 201. After a force push (commits API with `force: true`), approving with the old `sha`: 409 `{"message":"SHA does not match HEAD of source branch: <new sha>"}`. A normal push did not reset the bot's approval on CE (`approved_by` still listed the bot, reviewer state `approved`).

Consequence: send `sha` on every approve and treat 409 as "skip approval", as step 8 plans. On CE, a stale approval survives pushes, so an approve-capable Run must unapprove when its Verdict is no longer "approved".

On EE 19.6.2 Premium with "Remove all approvals when commits are added" on (`reset_approvals_on_push: true`), a normal push removed the bot's approval and set its reviewer state to `unapproved`. The reset runs asynchronously: a read 12 seconds after the push still listed the bot in `approved_by`, and a read 15 to 30 seconds after showed it removed. Approving with the pre-push `sha` answered 409 after a normal push and after a force push alike.

### Q10. Premium merge block

Observed on GitLab EE 19.6.2 Premium (`git.tech.rz.db.de`, revision `4241a0b6b77`) with a Developer project access token, on a merge request without approval rules:

| Bot call | `detailed_merge_status` | Bot reviewer state |
| --- | --- | --- |
| `bulk_publish?reviewer_state=requested_changes` (204) | `requested_changes` | `requested_changes` |
| `bulk_publish?reviewer_state=reviewed` (204) | `mergeable` | `reviewed` |
| `requested_changes` again, then `POST .../approve` (201) | `mergeable` | `approved` |

Consequence: on Premium a `requested_changes` Verdict blocks the merge until the next Run sends `reviewed` or approves. Both lift it without a human.

### Q11. Clearing `requested_changes`

`bulk_publish` with `reviewed` and no drafts changed the bot's state from `requested_changes` to `reviewed` (Q3). `POST .../approve` changed it to `approved` and added the bot to `approved_by`; `POST .../unapprove` then set `unapproved`. On CE there is no merge block to clear. On Premium both calls lift it (Q10).

### Q12. Positionless discussion, human reply, resolve

`POST .../discussions` with only `body`: the discussion has `individual_note: false` and a `DiscussionNote` with `resolvable: true`. After a human reply, `PUT .../discussions/:id?resolved=true` by the bot answered 200, and both notes read back `resolved: true`.

Consequence: posting positionless Findings as discussions and resolving by discussion id works as designed.

### Q13. Escaping quick actions, suggestion fences

Each variant was a note `Finding text.` plus a `/label` command, sent as a published note, a draft note and a `bulk_publish` summary. The results were the same in all three contexts.

Ran: a command alone on its line at column 0 (also after `\r\n`); a column-0 command between list-item fences (`- item\n  ` + "```" + `\n/label\n  ` + "```").

Stayed inert: two leading spaces; after a bare `\r` (GitLab deletes it and joins the lines); mid-line; inline code; blockquote; inside `<!-- -->`; backtick fence, with or without info string; four-backtick fence; closing fence longer than the opening; tilde fence; fences indented three spaces; indented code; an unclosed fence; a backtick fence "closed" by `~~~`; a four-backtick fence "closed" by three backticks; a fence inside a list item; a `suggestion` fence.

Suggestions: a four-backtick `suggestion:-2+0` fence holding a three-backtick block was stored as one suggestion whose `to_content` contains the inner fence. A tilde `suggestion` fence also counts as a suggestion.

Consequence: Findings 3 and 4 at the top. Longer suggestion fences work as ADR 0002 assumes.

### Q14. New comment, edit, system note

`object_attributes.action` is `create` for a new note and `update` for an edit (same `id` and `discussion_id`). Every Note Hook observed had `system: false`; system notes sent no Note Hook at all.

Consequence: store only `action: create`; keep the `system` check as a guard even though CE did not send system notes.

### Q15. `GET /metadata`

Status 200 for a Developer bot: `{"version":"19.6.2","revision":"1d622aeef06","kas":{...},"enterprise":false,"plan":"free"}`.

Consequence: CE reports `plan: "free"`. An unknown or missing `plan` should get the CE behaviour (no merge block, one reviewer); that choice belongs to #7.

### Q16. Draft note positions

Each case: `POST .../draft_notes` with the position, then `PUT .../draft_notes/:id/publish`, then for comparison `POST .../discussions` with the same position.

| Position | Draft create | Publish | Note created | Direct discussion |
| --- | --- | --- | --- | --- |
| added line, current refs | 201 | 204 | `DiffNote` | 201 |
| added line 999 | 201 | 204 | none, draft deleted | 400 `line_code can't be blank, must be a valid line code` |
| context line, `new_line` only | 201 | 204 | none, draft deleted | 400, same message |
| context line, `old_line` and `new_line` | 201 | 204 | `DiffNote` | 201 |
| removed line, `old_line` only | 201 | 204 | `DiffNote` | 201 |
| unchanged line outside any hunk, both lines | 201 | 204 | `DiffNote` | 201 |
| renamed file, `old_path` old name | 201 | 204 | `DiffNote` | 201 |
| renamed file, both paths the new name | 201 | 204 | `DiffNote` | 201 |
| added line, `diff_refs` from before a push | 201 | 204 | `DiffNote` with the old `head_sha` | 201 |

The same stale draft through `bulk_publish`: 201, 204, published as a `DiffNote`. No draft was left over in any case.

Consequence: Findings 1 and 2 at the top. Lines outside hunks are accepted, so the adapter's own hunk check is the only thing deciding where a Finding goes.

### Q17. Draft note without a position

Published by `bulk_publish` as a discussion with `individual_note: false` and a `DiscussionNote` with `resolvable: true`. True from 18.6.0 on (Finding 6).

### Q18. Suggestion ranges

Diff notes on an added file, read back through `Note#suggestions` (`from_line`, `to_line`):

| Note | Suggestion | Lines replaced |
| --- | --- | --- |
| range 3 to 5 (`line_range`, `new_line: 5`) | plain `suggestion` | 5 to 5 |
| range 3 to 5 | `suggestion:-0+0` | 5 to 5 |
| range 3 to 5 | `suggestion:-2+0` | 3 to 5 |
| single line 5 | `suggestion:-2+0` | 3 to 5 |
| single line 5 | `suggestion:-0+1` | 5 to 6 |

The offsets count from the note's own line (the end of the range), and `line_range` does not widen the suggestion.

Consequence: for a Finding spanning `start..end`, write `suggestion:-(end-start)+0` on a note positioned at `end`.

### Q19. Inherited members through a private group

Project in a subgroup of a private group; the user is a Developer of the parent group only. With a Developer project bot: `GET /projects/:id/members/all/:user_id` 200 with `access_level: 30`; `GET /projects/:id/members/:user_id` 404; a non-member on `members/all` 404. (`GET /groups/:id/members/all` was 403 for the project bot.)

Consequence: use `members/all`; its 404 means "not a member", as `docs/data-model.md` says.

### Q20. Replying to a standalone comment

alice posts with `POST .../notes` (`individual_note: true`, Note Hook `type: null`). The bot's `POST .../discussions/:discussion_id/notes` on that discussion answered 201 with a `DiscussionNote`, and the discussion became a thread (`individual_note: false`, notes by alice then the bot). The reply's Note Hook has the same `discussion_id` (fixture `note-merge-request-reply-to-individual-note.json`).

Consequence: the plain-note fallback in `docs/data-model.md` is not needed on 19.6.2; replying through the discussion works. Keep the fallback only if older versions turn out to differ.

### Q21. `merge_request` fields on a Note Hook

Present: `source_project_id`, `target_project_id`, `author_id`, `draft`, `state` (`opened`), `last_commit.id`, plus `iid`, `source_branch`, `target_branch`, `target_branch_protected`, `merge_status`, `detailed_merge_status`, `blocking_discussions_resolved`, `labels`, `reviewer_ids` and timestamps. Notes on issues and commits carry no `merge_request`. A note posted and followed at once by a push carried the head from before the push in `last_commit.id`.

Consequence: `last_commit.id` is usable as the head the commenter saw (one sample; it reflects the head when the note was saved).

### Q22. Fetching blobs into a partial clone

A bare `--filter=blob:none` clone fetched `refs/merge-requests/<iid>/head` (five commits), then fetched the README blob of that head by id with `git fetch --filter=blob:none --stdin`. git sent the five commits as `have`, GitLab answered `ACK <head>` and `ready`, and sent a pack without the blob: `fatal: bad revision <blob>`, `did not send all necessary objects`. With `-c fetch.negotiationAlgorithm=noop` (no `have` lines, which is what git's own promisor fetch uses) the blob arrived. A plain `git upload-pack` behind `git http-backend` sent the blob either way, so the repo cache tests cannot show this.

Consequence: the repo cache fetches objects by id with `fetch.negotiationAlgorithm=noop`.

### Q23. Approving twice, and a 5 MB file in a compare

Observed for #13 with a root token on the same image. `POST .../approve` with the head `sha` answered 201; a second call answered 401 `{"message":"401 Unauthorized"}`. `POST .../unapprove` answered 201, and a second call 404. A merge request adding a 5 MB single-line file and a small one: `GET .../repository/compare` returned 1,882 bytes, with the big file as `diff: ""`, `collapsed: true`, `too_large: false`.

Consequence: read `GET .../approvals` before approving or unapproving instead of treating 401 as success. The compare API never hands over a file over GitLab's diff limits, so the byte cap treats a collapsed or `too_large` file as over it and leaves it out with a notice.

### Q24. Labels from `add_labels`

Observed for #31 on CE 19.6.2 with a Developer project access token: `PUT /projects/:id/merge_requests/:iid` with `add_labels=review-effort::3` on a project without that label created the project label and set it, and a later call with `add_labels=review-effort::1` and the other four levels in `remove_labels` left only `review-effort::1` (`apps/server/src/publishing/reviewer-guide.gitlab.test.ts`).

Consequence: the effort label needs no setup and no Maintainer role.

### Q25. A user's role in a group, through the Bot User

Observed for #43 on the same image (`apps/server/src/forge/group-member.gitlab.test.ts`). A private outer group with a subgroup and a Project in it; a user is Maintainer of the outer group. A Developer group access token on the outer group: `GET /groups/<subgroup path>/members/all/:user_id` 200 with `access_level: 40` (inherited), a non-member 404. A Developer project access token on the Project: 403 for the same call, as in Q19; GitLab CE 19.6.3 sometimes answers 404 instead, hiding the group. Either answer means the Project token cannot read the group's members.

Consequence: the web app reads group roles with the Bot User of an enabled Project below the group. A group token answers them; a project token cannot, so with project tokens only `admins` change group Learnings.

## Not verifiable here

These need a paid tier or another version. Commands assume `GITLAB=https://gitlab.example.com`, a test project id `$P`, a merge request `$MR` and a Developer project access token `$BOT`.

- Q10, the Premium half of Q4 and Q11, step 6 (multiple reviewers) and step 7 (approval reset on push) were run on EE 19.6.2 Premium; the answers are in those sections. Ultimate-only behaviour is still open. The original procedure, kept for another instance:
  1. `curl -s -X POST -H "PRIVATE-TOKEN: $BOT" "$GITLAB/api/v4/projects/$P/merge_requests/$MR/draft_notes/bulk_publish?reviewer_state=requested_changes" -w '%{http_code}\n'`
  2. `curl -s -H "PRIVATE-TOKEN: $BOT" "$GITLAB/api/v4/projects/$P/merge_requests/$MR" | jq .detailed_merge_status` (expect `requested_changes` if it blocks)
  3. `curl -s -H "PRIVATE-TOKEN: $BOT" "$GITLAB/api/v4/projects/$P/merge_requests/$MR/reviewers" | jq '.[] | {u: .user.username, state}'` (did the bot get the state, or `reviewed` as a fallback?)
  4. Repeat step 1 with `reviewer_state=reviewed`, then step 2: does the block lift?
  5. Request changes again, then `curl -s -X POST -H "PRIVATE-TOKEN: $BOT" "$GITLAB/api/v4/projects/$P/merge_requests/$MR/approve"` and step 2.
  6. On a merge request that already has a human reviewer, run step 1 and step 3: with multiple reviewers allowed, is the bot added next to the human?
  7. With "Remove all approvals when commits are added" on, approve, push, and read `GET .../approvals`.
- The lowest version for `reviewer_state` on `bulk_publish` (Q3), and for Q16, Q17 and Q20 on older instances. Run the spikes against an older image: change `image:` of the `gitlab` service in `compose.yaml` to, for example, `gitlab/gitlab-ce:18.6.0-ce.0`, then run the commands in `spikes/gitlab/README.md`. On an existing instance without a human reviewer, run step 1 and then step 3: if the bot is not listed with a state, the parameter had no effect there (a 204 alone does not show that the parameter was applied).
