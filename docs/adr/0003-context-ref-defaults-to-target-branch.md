# Skills and AGENTS.md come from the target branch

A Change Request must not rewrite the instructions of its own reviewer. Two refs are involved:

- The config ref decides where `.crunch-it.yml` is read from. It is the target branch when that branch is protected or is the default branch, otherwise the default branch. Whether a branch is protected comes from the Forge's evaluated branch record (on GitLab `GET /projects/:id/repository/branches/:branch`, which covers wildcard and group rules), not from comparing names. If that call fails, the Run fails and retries; it never falls back to treating the branch as unprotected. It is never the merge request head and cannot be configured, which avoids a loop where the file would choose its own source.
- The Context Ref decides where `AGENTS.md` and skills come from. It defaults to the target branch, subject to the same protected-or-default rule. A host-permitted setting (`target`, `head`, or a named branch) lets teams try new skills on a branch. It applies only to `AGENTS.md` and skills, and on a fork merge request it is always forced back to the config ref.

A Run whose Context Ref is not the config ref's branch cannot approve or request changes. It can only comment. A target branch that is neither protected nor the default would let anyone who can push branches plant instructions there, so a Run on such a target reads from the default branch and can only comment.

Branch names and a named Context Ref reach `git` only after `git check-ref-format --branch` accepts them, are expanded to `refs/heads/<name>`, and follow `--` on every command line, so a name such as `--upload-pack=...` or a non-branch ref cannot inject an option or fetch an unintended ref.

Nothing is auto-discovered from the reviewed code. The runner passes `AGENTS.md` and skills explicitly from the Context Ref. Project `.pi/` extensions, settings and prompt templates never load from any branch. Only operator-installed Pi Profile packages load (`docs/pi-profile.md`). pi's SDK does not enforce this by itself: it defaults to a trusted project and loads `AGENTS.md` and `CLAUDE.md` from the working directory regardless of trust, so the runner constructs pi's loaders explicitly.
