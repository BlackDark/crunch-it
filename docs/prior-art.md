# Prior art: PR-Agent fork

Source: `BlackDark/fork-pr-agent`, branch `feat/gitlab-review-ux` (about 20 commits on top of `The-PR-Agent/pr-agent`, Python). It is the behavioural spec for GitLab UX here. Do not port code.

Behaviours already proven on GitLab 19.6:

- **Reviewer state**: add the bot as reviewer, then `POST /projects/:id/merge_requests/:iid/draft_notes/bulk_publish` with `reviewer_state` (GitLab 19.1+). `requested_changes` blocks the merge until the same user approves; `reviewed` lifts the block. Approval stays a separate setting.
- **One status comment**: a single note per MR, edited in place, merged into the review summary. It shows a running alert, the last runs, token totals and cost. State lives in a hidden marker, read only from the bot's own notes.
- **Cost**: a host-owned price table keyed by model name. An unpriced call makes the total a lower bound.
- **Thread resolution**: resolve only the thread of the fixed finding, matched by note id, not by line. A finding the bot resolved earlier that is still present is posted again.
- **Outdated notices**: GitLab cannot minimise comments, so stale notices are rewritten as collapsed blocks with the identity marker kept.
- **Head freshness**: without a pipeline, use the creation time of the diff version that carries the head commit.
- **Reply routing**: answer `@mention` and replies in the bot's own threads.
- **Config security**: host-only keys cannot be set from a repo file or comment.
