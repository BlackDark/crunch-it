# Skills and AGENTS.md come from the target branch

The Context Ref defaults to the target branch, so a Change Request cannot rewrite the instructions of its own reviewer. It is configurable globally and per Project (`target`, `head`, or a named branch) so teams can try new skills on a branch.

Two rules limit merge power:

- A Run whose Context Ref is not the target branch cannot approve or request changes. It can only comment.
- If the target branch is neither protected nor the Project's default branch, anyone who can push branches could plant instructions there. Such a Run reads its context from the default branch and can only comment.

Project-scoped extensions, settings, skills, prompt templates and context files are never loaded from the repository being reviewed. Only operator-installed Pi Profile packages load (`docs/pi-profile.md`). pi's SDK does not enforce this by itself: it defaults to a trusted project and loads `AGENTS.md` and `CLAUDE.md` from the working directory regardless of trust, so the runner constructs pi's loaders explicitly.
