# Skills and AGENTS.md come from the target branch

The Context Ref defaults to the target branch, so a Change Request cannot rewrite the instructions of its own reviewer. It is configurable globally and per Project (`target`, `head`, or a named branch) so teams can try new skills on a branch. A Run with any other Context Ref cannot approve or request changes; it can only comment. pi runs with extensions, project settings and prompt templates disabled regardless of the ref.
