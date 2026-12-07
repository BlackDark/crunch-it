# GitLab webhook fixtures

Request bodies recorded from GitLab CE 19.6.2 (`gitlab/gitlab-ce:19.6.2-ce.0`) by `spikes/gitlab/webhooks.spike.ts` and `spikes/gitlab/reviewers.spike.ts` (#15). The `X-Gitlab-Event` header is `Merge Request Hook` for `merge-request-*` files and `Note Hook` for `note-*` files. The signing headers are not kept, because sanitising the body breaks the signature anyway.

Sanitised: the instance URL is `https://gitlab.example.com`, the group is `acme`, the project is `app`, the human users are `alice` (MR author) and `bob` (reviewer), the Bot User is `project_1_bot_crunch_it`, and the source branch is `feature`. Ids, SHAs and timestamps are as recorded, so ids within one file agree with each other but not across the two spike runs.

| File | What produced it | Ingress rule (#3) |
| --- | --- | --- |
| `merge-request-open.json` | alice opens the MR | trigger |
| `merge-request-update-push.json` | alice pushes a commit; `object_attributes.oldrev` set, `changes` empty | trigger |
| `merge-request-update-ready-to-draft.json` | title gets `Draft: `; `changes.draft` false to true | store, schedule nothing |
| `merge-request-update-draft-to-ready.json` | `Draft: ` removed; `changes.draft` true to false | trigger |
| `merge-request-update-target-branch.json` | target branch `main` to `release`; `changes.target_branch` | trigger |
| `merge-request-update-labels.json` | label `bug` added; `changes.labels` | ignore |
| `merge-request-update-reviewers.json` | bob set as reviewer; `changes.reviewers` | ignore |
| `merge-request-update-reviewer-state.json` | the Bot User calls `bulk_publish` with `reviewer_state=requested_changes`; `changes.reviewers` carries the new `state` | ignore (Bot User) |
| `merge-request-update-all-threads-resolved.json` | alice resolves the last open thread; `changes` empty, no `oldrev` | ignore |
| `merge-request-close.json` | alice closes the MR; `action` `close` | cleanup |
| `merge-request-update-on-close.json` | second delivery for the same close; `action` `update`, `changes.state_id` | ignore |
| `merge-request-reopen.json` | alice reopens the MR; `action` `reopen` | trigger |
| `merge-request-update-on-reopen.json` | second delivery for the same reopen; `action` `update`, `changes.state_id` | ignore |
| `merge-request-merge.json` | root merges the MR into `release` | cleanup |
| `note-merge-request-individual.json` | alice posts a standalone comment (`type` null, its own `discussion_id`) | store |
| `note-merge-request-discussion-start.json` | bob starts a thread without a position (`type` `DiscussionNote`) | store |
| `note-merge-request-discussion-reply.json` | alice replies in bob's thread (same `discussion_id`) | store |
| `note-merge-request-diff.json` | bob comments on a diff line (`type` `DiffNote`, `position` set) | store |
| `note-merge-request-edit.json` | alice edits her standalone comment; `action` `update` | ignore |
| `note-merge-request-reply-to-individual-note.json` | the Bot User replies to alice's standalone comment through the discussions API | ignore (Bot User) |
| `note-issue.json` | alice comments on an issue (`noteable_type` `Issue`) | ignore |
| `note-commit.json` | alice comments on a commit (`noteable_type` `Commit`) | ignore |

GitLab sent no Note Hook for system notes (label, reviewer, target branch, push, resolve and requested-changes notes) during these runs, so there is no system note fixture.
